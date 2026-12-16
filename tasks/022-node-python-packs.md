# 022 Packs: Node 22, ESLint flat config and Python 3.12

Read `docs/plans/build.md` and `recipes/java17`. Depends on 012. The oracle so far knows only Java, so this task adds an interface and two more implementations.

## Build

1. `packages/challenger/src/oracle.ts`: interface `LanguageOracle` with `inventory`, `runTests`, `versionCheck` and `behaviour`. Move the Java code behind it without changing its results.
2. `node` oracle: test inventory from a parser for Vitest, Jest, Mocha and `node:test`, including `.skip`, `.only` and `.todo`. Adding `.only` counts as dropping tests. The version check runs the tests on the target version and compares `engines`.
3. `python` oracle: inventory with `ast`, covering pytest and unittest, `skip` and `xfail` marks. The version check runs the tests on the target interpreter. A missing interpreter is a `not_run` check, and the module is parked.
4. `recipes/node22`, `recipes/eslint-flat` and `recipes/py312`, each with `pack.yml`, `guide.md`, `gitar/` and a fixture. `eslint-flat` compares the rules that apply to each file before and after with `eslint --print-config`. A rule that was lost or weakened is a refusal.
5. Mutation testing and fuzzing are `not_run` for these packs, and reports say so.

## Accepted when

- All Java tests from 008 and 009 pass unchanged.
- Each pack migrates its fixture, and for each language the patches that delete an assertion, skip a test and drop a test are refused.
