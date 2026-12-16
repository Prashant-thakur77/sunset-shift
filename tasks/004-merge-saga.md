# 004 Merge saga

Read `docs/plans/build.md` and `vendor-docs/omega/examples/cookbook/42-payment-saga`. Depends on 003.

## Build, in `packages/saga`

`runMergeSaga(ctx, input: { repo; module; patchHash; prNumber; headSha; baseBranch }, remote: MergeRemote): Promise<SagaOutcome>` with `runOmegaDurableTaskEpoch`.

```ts
interface MergeRemote {
  getPullRequest(n: number): Promise<{ state: "open" | "closed" | "merged"; headSha: string; mergeCommit?: string }>;
  isOnBase(sha: string, base: string): Promise<boolean>;
  merge(n: number, expectedHeadSha: string): Promise<{ mergeCommit: string }>;
  openRevert(mergeCommit: string, marker: string): Promise<{ prNumber: number }>;
  findRevert(marker: string): Promise<{ prNumber: number } | undefined>;
}
type SagaOutcome =
  | { state: "merged"; mergeCommit: string; source: "performed" | "reconciled" }
  | { state: "parked"; reason: string; compensation?: { prNumber: number } };
```

Steps: record intent, reconcile, merge, verify the commit is on the base branch, record the receipt.

- The head SHA changed since the checks passed: do not merge; park with `head_moved`.
- The pull request was closed without merging: park with `closed_externally`.
- Verification or the receipt fails after the merge: open one revert pull request, then park. Never push to the base branch directly.

A GitHub implementation of `MergeRemote` goes in `packages/tools/src/github.ts`, using `gh api` with argument arrays.

## Accepted when

- Killing the process at every step, then resuming, gives one merge request on the fake remote.
- A merge that succeeded remotely while the response was lost ends as `merged` with `source: "reconciled"`.
- Running compensation twice opens one revert.
- `head_moved` and `closed_externally` each have a test.
