# Task 186: the study judges a multi-module project through its root

`eval/challenge_patch.ts` captures and judges each module in its own folder. For `conversation-kit` and `ph-css`
this gives nothing: `the test class path could not be read: ... 'parent.relativePath' points at wrong local POM`, so
the behaviour check does not run, and modules that need a sibling cannot be captured at all. The crew itself
measures such a project through its parent: `captureManifest` and `challenge` on the root folder build the whole
tree once and compare every part.

## Change

In `eval/challenge_patch.ts`: when the root POM (path `.`) has packaging `pom` and at least one listed module
with tests lies below it, capture and judge the root once instead of each of these modules. The root counts as
having tests then, although its own folder holds none. Its report names the root module; the checks'
details already say which parts were compared. A module outside the root's module list is judged alone as
today, and so is everything in a project with one module. `listModules` gives the root with its path and
packaging; check `scoutModules` in the same file and `readReactor` in `packages/challenger/src/reactor.ts` for the
exact names.

## Tests

`eval/challenge_patch.test.ts`: a root `pom` with two modules with tests is captured once in the root folder;
a project with one module is judged as before; a root `pom` whose modules have no tests judges nothing.

## Limits

- Only `eval/challenge_patch.ts` and `eval/challenge_patch.test.ts`. Strict TypeScript, no `any`. No attribution
  lines. Tests make no network calls.
- No command may take more than 90 seconds: run only `pnpm exec vitest run eval/challenge_patch.test.ts`,
  `pnpm lint` and `pnpm typecheck`.
