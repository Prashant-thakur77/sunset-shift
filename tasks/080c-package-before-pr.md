# Task 080c: check the packaging before a pull request is opened

The work of tasks 080 and 080b is in this working tree, uncommitted. The new check `package` runs only in the Gatekeeper's Challenger step, which comes after the pull request, the SonarQube scan and the review. A module that no longer packages therefore costs a pull request and a scan (about 6 minutes) before anyone tells the Migrator.

- Pass the same `packageBefore` to the Challenger runs that judge a patch before the pull request: the one after the codemod and the ones inside the Migrator's attempts. Find where they are made (`packages/crew/src/wiring.ts`, `packages/crew/src/agents/migrator.ts`, the codemod's path) and share one function, so the old build is measured once per module and base commit and the stored result is reused by all of them.
- A `package_failed` refusal goes to the Migrator like any other refusal, with its error lines.
- A pack in `test-migration` mode keeps its own evaluator and does not run the check, as now.
- The archive files the check writes below `target/` must not end up in the patch: check how the patch is made and that ignored and build folders stay out. Say in the final text what you found.
- Two modules can run at once: two measurements of the same module cannot happen, but two different modules of one repository can; make sure they do not share a temporary folder or a file.
- Tests for: the pre-pull-request run refuses with `package_failed` when the old code packaged; the old build is measured once although three Challenger runs ask for it.

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run --maxWorkers=4 packages/crew packages/challenger`. Do not commit. Do not edit docs or `recipes/`.
