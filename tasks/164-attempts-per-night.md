# Task 164: a new night gives a module its attempts back

`maxAttemptsPerModule` of `config/nightly.json` is a limit of one night, and the Migrator counts that way: it begins at its first attempt every night. `runModule` in
`packages/crew/src/pipeline.ts` does not: it starts `attempts` and `environmentRetries` at the carried outcome's numbers. A module that ended last night with 5 of 5 attempts and starts again from its
base commit then has none left for a patch the recipes alone wrote: the first refusal by SonarQube or Gitar ends it with `attempt_limit: 5 of 5 attempts made`, without Tirion ever seeing it. The log also says
"attempt 5" for work that has just begun, and the same happens to `environmentRetries`.

Change: when a module starts from the beginning (the step "0b. a start from the beginning starts at the base commit"), set `attempts` and `environmentRetries` to 0. Keep the carried numbers when the module goes on
from an approval, and the checkpoint's numbers when it resumes after a crash. Check that `baseShown` below that point still sees the carried outcome's own numbers (it reads `carried.attempts`). Check who reads the
outcome's `attempts` of a carried module later (memory, report, `nightsCarried`) and keep their meaning; say in your final text what you found.

Tests in `packages/crew/src/pipeline.test.ts` or `pipeline.checkpoint.test.ts`: a module carried over with 5 attempts whose recipe patch is refused by the gate is sent to the Migrator and can merge; one carried with an
approval keeps its number; one resumed from a checkpoint keeps the checkpoint's number; `environmentRetries` starts at 0.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
