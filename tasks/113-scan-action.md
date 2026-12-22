# 113: A GitHub Action that shows the work order on a repository's own page

Read `AGENTS.md`. Do not commit. Change only the files this task needs.

## Why

`pnpm sunset scan` needs a checkout of this project. A team should see what a night would do with its repository
from three lines of workflow, before it installs anything.

## What to build

1. `action.yml` at the root of this repository: a composite action named `Sunset Shift scan`.
   - Input `repository`: what to scan, as `sunset scan` takes it. Default: the caller's checked-out workspace
     (`${{ github.workspace }}`).
   - Steps: set up Node 22 with `actions/setup-node`, pinned to the same commit as in `.github/workflows/ci.yml`, with
     its package manager cache off; then in `${{ github.action_path }}` install with the frozen lockfile and build, using
     `npx --yes pnpm@<the version in package.json's packageManager>` (the `pnpm/action-setup` action reads the
     caller's `package.json` and can clash with it, so do not use it); then run the scan.
   - Every value from an input or the `github` context reaches a script through `env:`, never by `${{ }}` inside
     `run:`. Quote every variable. `shell: bash` with `set -euo pipefail`.
   - `SUNSET_HOME` is a folder below `$RUNNER_TEMP`.
   - The text output goes to the log and to `$GITHUB_STEP_SUMMARY` under the heading `## What a night would do here`.
     The text is untrusted: indent every line by four spaces in the summary so that it stays a code block whatever it
     holds. Do not use a fence.
   - The step fails when the scan fails, and its message is then in the log.
   - It needs no secret and no token, and the workflow that uses it needs only `contents: read`.
2. A job `action` in `.github/workflows/ci.yml` that runs `uses: ./` on a small Maven fixture that is already in this
   repository (find one with a `pom.xml` and tests; do not add a new one), then checks in a script step that the summary
   text or a repeated run holds the module line it should. Note that `$GITHUB_STEP_SUMMARY` is per step: if the check
   cannot read it, give the action an output `report` with the path of the text file, and check that file. Same
   permissions and `persist-credentials: false` as the other jobs, and a `timeout-minutes`.
3. A test beside the other script tests that reads `action.yml` and checks: each `uses:` is pinned to a full commit, no
   `${{` inside a `run:` text, and the pnpm version equals the one in `package.json`. Use a YAML parser that is already a
   dependency. If none is reachable from there, look for how other tests read YAML.
4. `packages/crew/src/cli.ts`: a usage error of `scan` or `report` exits with 2 also when an option comes before the
   command (`--json scan a b`). Take the command name from the parsed positionals when parsing got that far, else from the
   first argument that is `scan` or `report` before any other word. Add the test.

Do not edit README.md. Say at the end which fixture you used and what the check compares.

## Check

`pnpm typecheck`, `pnpm lint`, and the tests of the files you touched with `pnpm vitest run <files>`. Do not run the whole
suite.
