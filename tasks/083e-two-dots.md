# 083e: folder names that start with two dots

Review finding on pull request 105: `isWithin` in `packages/challenger/src/sandbox.ts` tests
`!rel.startsWith("..")`, so `/home/u/..cache` counts as outside `/home/u`. A JDK in such a folder
stays hidden from the build.

1. Compare with the parent segment only: `rel !== ".."` and not `rel.startsWith(`..${sep}`)`.
2. Look for the same test in other path checks of the repository (`packages/*/src`, not tests) and
   correct each the same way, or use one shared function where a package already has one.
3. Tests for a name that starts with two dots, on both sides (inside and outside).
4. Run the tests of the changed files, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not use command substitution in the shell commands you run.
