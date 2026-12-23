# Task 178: the start marker names the test pull request, not the call

Task 177 added `<checkpoint>.started` in `packages/crew/src/night.ts`. It holds the `call` (`<module key>:<attempt>`). In the real run of today the restart did not repeat the call: `controller.resubmitted` with `attempt: 3`, `status: "failed"`, `testPullRequest: "2"`, after the run of attempt 2 had been cut off. So the marker would not match and the module would start from the beginning again.

1. The marker holds the test pull request the start followed (`stored.testPullRequest`), and `startBegun` compares that. A later run of the module for the same pull request, with whatever attempt number, goes on from its worktree and checkpoint (`fromStart: false`). Another test pull request starts from the first step (`fromStart: true`).
2. The comment of the marker says so.
3. Tests in `night.test-pr.test.ts`, through the real `runNight`:
   - the start after the merge gets its worktree, then the run crashes while the module works (the harness of the existing crash test: an event sink that throws, but here on an event of the module after `moduleInput` has returned). The controller submits the module again, and `moduleInput` is then asked with `fromStart: false`. The list of starts is exactly `[false, true, false]`.
   - the existing test of a crash inside `moduleInput` stays `[false, true, true]`.
   - a marker of another pull request does not count: write the marker with another number before the start, and the start after the merge still has `fromStart: true`.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
