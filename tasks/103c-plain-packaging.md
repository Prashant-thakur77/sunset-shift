# 103c: Plain words for the two new packaging events

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet
list") fails: task 103 added the kinds `package_fell_back` (Challenger, `packages/challenger/src/challenge.ts`)
and `package_before_fell_back` (`packages/crew/src/wiring-gates.ts`) without a line for people.

Add a formatter for each in `packages/core/src/plain-log.ts`, in the style of the packaging lines
beside them: the first says that the module is checked with `package` and not `verify`, because the old
code already fails at `verify`; the second says that the old build failed at `verify`, so `package` was
measured, and how that ended (`status`). Add the two examples to the tests as the other kinds have.

Rules: do not commit, do not edit `docs/`, no command substitution. Run `plain-log.test.ts`, then
`pnpm typecheck` and `pnpm lint`.
