# 075: A resumed Tirion session gets its real cap, and the crew's build result

Files: `packages/tools/src/tirion/worker.ts`, `packages/crew/src/agents/migrator.ts`, `packages/crew/src/agents/characterizer.ts`, `packages/crew/src/agents/build-text.ts`, `packages/crew/src/wiring.ts` if a dependency must be passed, `packages/core/src/plain-log.ts`, `docs/deviations.md` (the row "Tirion's per-run spending cap"), and their tests. Change nothing else. Do not commit.

Seen on 22 December 2026 on a real module, in a daytime rehearsal whose folder has the future epoch `runs/2026-12-26` (`sess_e2628fb56962a31b`): the first run of a session with a cap of $1.00 cost $0.38 and ended on a refused permission. The crew resumed the session with `TIRION_SESSION_COST_CAP_USD=0.620186`. Tirion answered `session cost cap would be exceeded: $0.38 of the $0.62 cap spent` and stopped without a request.

## 1. The cap of a resumed session

Tirion's session cap counts everything the session has ever spent, also before a resume. `worker.ts` subtracts the earlier spend from `maxUsd` and passes the rest as the cap, so the spend is subtracted twice.

- Keep the calculation of what is left (`capUsd`), the check that nothing is left, and every reservation and settlement as they are.
- Pass to Tirion, as the session cap, what is left **plus what the resumed session has already spent** (the same figure that was subtracted for that session). For a new session nothing changes. Never pass more than `task.maxUsd`.
- An earlier run settled as an estimate still counts as fully spent, so nothing is started.
- Correct the row in `docs/deviations.md` with this measurement.

## 2. The crew builds when Tirion may not

The refused command is usually the build that `buildInstructions` tells Tirion to run. Tirion's guard sometimes takes it for a write outside the workspace or a use of the network. The guard stays as it is and nothing works around it. Instead, after a refused permission and before the resume:

- The crew runs that build itself, in the worktree, with the function it already uses for its own Maven runs outside Tirion (`runMaven`, as the dependency resolution in `migrator.ts` does): offline, same local repositories, same JDK, goal `test`, a time limit of 10 minutes. It emits `crew_build_started` and `crew_build_done` with the exit code, duration and test counts when the output has them, each with a sentence in the plain log.
- The resumed session's prompt is the present note, rewritten: the command was refused; do not run it again or try another way to run it; the crew ran the build; here is the result. Then the exit code and the end of the output (at most 6,000 characters; prefer the lines with `ERROR`, `Tests run:`, `FAIL` and `BUILD`), fenced and introduced as data from the build, not instructions. Redact it with the function the evidence texts use. It ends with: fix what the result shows, then stop; the crew builds again and checks it.
- If the crew's build cannot start or times out, the note says so and the session is resumed all the same.
- The build leaves no change that counts as part of the patch (`target/` is already excluded).
- The same in the test keeper of the characterizer, with the old JDK it already uses.
- Allow up to 3 resumes per attempt instead of 2, since each now brings a result. The session's cap still holds for all of them.
- `buildInstructions` gets one more line: if the build command is refused, do not try another way to run it; the crew then runs it and sends the result.

## Tests

- worker: a resumed session with $0.38 spent of $1.00 gets a cap of $1.00, a fresh one gets $1.00, and one with other spend on the same task gets what is left plus its own spend.
- migrator: a refused permission leads to one crew build and a resume whose prompt holds its exit code and an error line, and no secret; a build that cannot start still resumes.
- characterizer: the same once.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/crew packages/tools packages/core` exit 0.
