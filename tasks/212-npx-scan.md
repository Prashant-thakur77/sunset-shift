# Task 212: `npx sunset-shift scan <repository>`

No command may take more than 90 seconds. Run only the tests named here. You have no network.

Today `pnpm sunset scan` needs a clone of this repository. Make the same scan a small npm package that works alone:
`npx sunset-shift scan <folder | owner/name | https://github.com/owner/name> [--json]`. Publishing is done by hand later;
do not publish.

1. A new workspace package `packages/npx` with `"name": "sunset-shift"`, `"version": "1.0.0"`, not private, licence
   Apache-2.0, type module, engines node >= 22.18.0, `"bin": { "sunset-shift": "./dist/cli.js" }`,
   `"files": ["dist"]` (npm adds README.md and LICENSE itself), `publishConfig.access` public, repository, homepage
   (https://sunset-shift.prashantthakur.dev) and bugs fields, a one-line description, keywords (java, java-17,
   migration, legacy, end-of-life). No `dependencies`: everything is bundled; workspace packages are devDependencies.
2. `src/cli.ts`: the commands `scan`, `--help` (also with no argument) and `--version`. `scan` calls the existing
   `runScanCommand` of `packages/crew` with the real wiring that `packages/crew/src/cli.ts` gives it; move shared wiring
   into one place instead of copying it. Exit codes stay as they are. Unknown command: usage on stderr, exit 2. The help
   says in one line that nothing is changed or sent, and that no key is needed. The output of the scan must not tell the user
   to run a `pnpm` command that this package lacks; say what to do in the repository instead, with its GitHub URL.
3. A build script for the package (`pnpm --filter sunset-shift run build`): esbuild, one ES module file for node22 with a
   `#!/usr/bin/env node` line, executable. esbuild 0.28.2 is already in the lockfile; add it as an exact devDependency of
   this package. Import only what the scan needs (deep relative imports or a small new export are fine) so that
   Omega and the model SDKs are not in the bundle. `pnpm -r run build` and `pnpm typecheck` must keep working, and Biome.
   The bundle must be under 1 MB and must not contain a local path of this machine.
4. `README.md` of the package, plain English, under 40 lines: what it does, the one command, a short example of the text
   output taken from a real run on a fixture of this repository, what it does not do (it changes nothing; the night crew
   itself runs from the repository), link to the repository. Copy the root LICENSE into the package.
5. Tests beside the code: help, version, unknown command; and one test that builds the bundle into a temporary folder
   below the test's own temp dir, runs it with `node` in a folder outside the repository on a small Java project the test
   writes, and compares the `--json` result with `runScanCommand` on the same folder. It also checks that the bundle holds
   no `@future-agi` module. No network.

Update `pnpm-lock.yaml` with `pnpm install --offline --lockfile-only` if you can; if that fails say so and leave it.
Then run `pnpm exec biome check packages/npx packages/crew`, `pnpm typecheck` and
`pnpm vitest run packages/npx packages/crew/src/scan-command.test.ts`. Change nothing else.
