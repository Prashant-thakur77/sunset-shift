# 083g: a module folder may start with two dots

Task 083f wrote the strict folder check inline in three files. Only `packages/crew/src/cli.ts` needs
it: `--runs-dir` is a command line argument and SonarQube follows that check. In the other two files
it refuses a valid module folder such as `..mod`, and the module drops out of the plan.

1. In `packages/challenger/src/reactor.ts` and `packages/challenger/src/build-settings.ts` use the
   shared `isWithin` of `./sandbox.js` again, as before task 083f, and remove the local copies of the
   check and any import that is no longer used.
2. In `packages/challenger/src/reactor.test.ts` the test about a folder name that starts with two
   dots expects the module to be read again: no problems, and the module is in the list. Keep the
   tests that refuse `../` and a symbolic link that leaves the repository.
3. `packages/crew/src/cli.ts` and its tests do not change.
4. Run `pnpm exec vitest run packages/challenger/src/reactor.test.ts packages/challenger/src/build-settings.test.ts packages/challenger/src/sandbox.test.ts`,
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
