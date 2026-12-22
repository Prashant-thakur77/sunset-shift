# 083f: the runs folder check stays where the analysis can see it

SonarQube's gate failed on pull request #105: security rating C, four findings of `tssecurity:S8707`
(path traversal from command line arguments) in `packages/crew/src/cli.ts`, lines 256, 259, 263 and
497. They are new because `isInside` in that file now calls the shared `isWithin`; before that the
check was written in the function with `path.relative`, and the analysis recognised it as the guard
of `--runs-dir`.

1. Write the check in `isInside` in `packages/crew/src/cli.ts` with `relative` and `isAbsolute`
   again, exactly as it was before task 083e: a relative path that is empty, or that does not start
   with `..` and is not absolute. A runs folder whose own name starts with two dots is refused by
   this; that is on purpose, and a short comment says so. Nothing else in the file changes, except
   the imports this needs.
2. Look at the other places that 083e changed to `isWithin`: where the path comes from a command line
   argument, a file of a repository or a model's answer, do the same. Where it does not, leave it.
   List them in the final text.
3. The existing tests stay. If a test expects a runs folder with a name such as `..x` to be accepted
   by the CLI, change it to expect the refusal.
4. Run `pnpm exec vitest run packages/crew/src/cli.test.ts packages/challenger/src/sandbox.test.ts`,
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
