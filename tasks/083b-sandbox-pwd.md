# 083b: the sandbox adds PWD to the build's environment

In the test "passes only an allow list of environment variables, with its own HOME and TMPDIR"
(`packages/challenger/src/maven.test.ts`), a real `bwrap` run shows one more variable: `PWD`.
`bwrap --chdir` sets it to the working folder inside the sandbox; it cannot be switched off and
holds nothing secret.

1. Make the test expect `PWD` exactly when the build runs in the sandbox, and check that its value
   is the build's working folder. Without the sandbox the list stays as it is.
2. Say so in one line of the comment above the environment's allow list in the code.
3. Check whether any other test or code compares the whole environment of a build, and treat it the
   same way.
4. Run `packages/challenger/src/maven.test.ts`, `pnpm -s typecheck` and `pnpm -s lint`. `bwrap`
   does not start inside your own sandbox; that is known, and the real run is checked outside it.

Change nothing else. Do not commit. Do not use command substitution in shell commands and do not
touch `.env.example`.
