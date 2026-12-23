# Task 149: the event of task 133 gets a plain log line

`hiding_flag_tests_ran` (`packages/challenger/src/manifest.ts`, task 133) has no formatter in `packages/core/src/plain-log.ts`. Add one in the style of its
neighbours: the setting, the file, and how many tests ran although the flag is there. The test "every kind the code emits has a formatter" also names
`framework_probe_opened`, `removed_answer_failed` and `removed_lines_answered`: those three are fixed on another branch, leave them.
Finish with `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
