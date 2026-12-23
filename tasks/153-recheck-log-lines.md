# Task 153: nine events without a plain log line

`packages/core/src/plain-log.ts` has no formatter for these events. Read the place that emits each one, then add a formatter in the style of its neighbours.
A person who reads the log should learn what happened and to which module, in one short sentence, without code words.

| Event | Emitted in |
| --- | --- |
| `child_recorded`, `child_not_run`, `children_time_limit` | `packages/challenger/src` (behaviour of the modules below a parent) |
| `capture_through_children` | `packages/challenger/src/manifest.ts` |
| `recheck_started`, `recheck_module` | `packages/crew/src` (the `recheck` command) |
| `test_keeper_check_red` | `packages/crew/src/agents/characterizer.ts` |
| `golden_explained_by_content`, `golden_parts_failed` | `packages/challenger/src/golden.ts` |

`golden_explained_by_content`: say that the text of a library object changed but its content did not, with the type; leave the long values out.

The test "every kind the code emits has a formatter" in `packages/core/src/plain-log.test.ts` does not see the last two, because they are emitted with
`options.emit?.(`. Make its search see that form too, and add what it then finds. Add one test per new formatter.

Run only `packages/core/src/plain-log.test.ts`, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
