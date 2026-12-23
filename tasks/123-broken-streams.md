# Task 123: a broken provider stream is not the module's failure

## Problem (night 2026-12-22)

Six Tirion runs ended with
`error: provider stream failed: Claude Code stopped before it answered · try again; gave up after 5 reconnect attempts over 20s`.
Five were `kafka-connect-jdbc-sink`: its Maven build takes more than two minutes. In each of the five
the session's shell command was moved to the background after 120 seconds (`operation_continues: true`
in the session's events) and the next request to the provider failed. The sixth (`copybook4java`) had
no background command. The crew recorded `outcome: failed`, counted each as an attempt of the module
and parked it with `attempt_limit: 5 of 5 attempts made`, although the Challenger had accepted its
patch and only one Gitar finding was left.

## What to do

1. `packages/tools/src/tirion/result.ts` and `worker.ts`: recognise this end from Tirion's own error
   text (`provider stream failed`, with the closing `gave up after N reconnect attempts`), never from
   the model's words. Report it as its own kind, for example `streamBroken: true`, with the session id.
2. `packages/crew/src/agents/migrator.ts` and the Test Keeper in `characterizer.ts`: do not count it as
   an attempt. Go on the way a refused command does today (`tirion_permission_resume`): the crew runs
   the module's build itself in the worktree, offline, and resumes the same session once with the
   result and the sentence that the crew runs the builds from here on. If the resumed session breaks
   too, start one new session with the same evidence and that sentence. If that breaks as well, end
   with the existing environment retry, so that the module is tried again later and its attempts are
   not spent.
3. Prevention: the crew has measured how long the module's build takes (the capture on the old JDK).
   When it took more than 90 seconds, the task file says that the crew runs the build after each turn
   and that the worker should not run the whole build itself.
4. Three different modules in a row with a broken stream is a fault of the machine or the provider:
   use the existing rule for machine faults.
5. Events: `tirion_stream_broken` with the module, the attempt and the session id, and one plain line
   in the readable log. The money spent is still booked.

## Tests (beside the code, fake Tirion, no network)

- A run that ends with the text above: no attempt counted, one build by the crew, one resume of the same
  session with its result.
- Broken twice, then a new session that works: the module passes, attempts counted once.
- Broken three times: an environment retry, attempts unchanged, the cost booked.
- The same words inside the model's answer of a run that ended well: nothing changes.
- A measured build of 100 seconds puts the sentence into the task file, one of 20 seconds does not.
- At least 80% line coverage of new code. `pnpm typecheck`, `pnpm lint` and the tests of `packages/crew`
  and `packages/tools` pass.

Do not change budgets, the SonarQube gate or anything under `runs/`. No attribution lines.

## Also seen: common-kafka (added 04:29 UTC)

Four of five attempts of `common-kafka-parent` ended the same way, each after a build of more than 120 seconds
that Tirion had moved to the background. Only one of the four was followed by a check of what was on disk. Three
modules were parked behind it. This is the second repository lost to this fault in one night.
`spring-security-fundamentals` (04:38 UTC) is a third one, in the Test Keeper: one broken stream parked the module
with `test_keeper_failed`.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
