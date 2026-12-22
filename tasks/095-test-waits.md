# 095: waits in tests give a slow machine time

CI failed on `packages/crew/src/wiring-gates.test.ts` ("measures the old build once although three
Challenger runs ask for it"): `vi.waitFor` gives up after 1 second by default, and two git checkouts
took longer there. The code is right.

1. Give every `vi.waitFor` in the repository's tests that waits for real work (git, a child process,
   files, a server) a limit of 10 seconds through its options, and the test that holds it a limit that
   is longer than the wait where the default of 5 seconds would end it first. Prefer one place: a
   setting in the Vitest configuration if the installed version has one for `waitFor` (look in its
   types), otherwise a small shared test helper if one fits the existing helpers, otherwise the option
   at each call.
2. A `waitFor` that runs on fake timers stays as it is.
3. No product code changes and no assertion gets weaker.
4. Run the changed test files, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
