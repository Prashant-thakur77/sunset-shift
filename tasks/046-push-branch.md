# Task 046: push the migration commit before opening its pull request

## What is wrong

On the 20 Dec night every module that reached the Gatekeeper was parked with
`GitHub POST /repos/<repo>/pulls answered HTTP 422`. The cause: nothing pushes the module's patch to
its branch. `gatekeep()` in `packages/crew/src/agents/gatekeeper.ts` calls
`deps.github.openPullRequest(...)` with `branch: input.branch` (for example
`sunset/com.taozhugongboy_enumstatemachine-6bfa9250d4`), but that branch never exists on GitHub.
The module worktree holds the patch as uncommitted changes on a detached HEAD at the base commit
(`sunset-base`). The GitHub fake in `packages/tools/src/test-support/github-fake.ts` accepts a pull
request whose head branch does not exist, so no test caught it.

A second case from the same night: the codemod produced an empty patch (`changedFiles: []`, patch hash
`e3b0c442...b855`, the hash of nothing) and the pipeline still went to the Gatekeeper and asked for a
pull request.

## What to build

1. **The fake must refuse what GitHub refuses.** `POST /repos/{repo}/pulls` in the GitHub fake answers
   422 when the head branch does not exist, or when head and base point at the same commit (no
   commits between them). Existing tests that relied on the old behaviour are updated to push a
   branch first; tests of the target repositories are not involved.

2. **Push the patch through `effect()` before the pull request.** Add a method to the GitHub client
   in `packages/tools/src/github/client.ts`, for example `pushPatch(ctx, spec)`, where `spec` holds
   `key`, `branch`, `baseSha`, `message`, `marker` and the changed files. It:
   - creates `branch` at `baseSha` with the existing `createBranch` (already journaled and
     reconciled);
   - commits the files on top with the git data API (trees and commits, as `pushFiles` does), with
     `marker` in the commit message body and **no marker file in the tree**, so the pull request diff
     holds only the migration;
   - supports deleted files (a tree entry with `sha: null`) and keeps each file's mode
     (`100755` for executables, else `100644`); a binary file or a symlink in the patch throws a clear
     error that names the path, and the pipeline parks the module with that reason;
   - reconciles by reading the branch head: if the head commit's message holds `marker`, the write is
     found and its sha returned; a branch at `baseSha` with no marker commit is not a finished write;
   - moves the ref without force.
   The key is `effectKey({ repo, module, patchHash, action: "push_patch" })`.

3. **Call it from the Gatekeeper.** Before `openPullRequest`, the Gatekeeper reads the changed files
   from the module worktree (`git diff --name-status <baseCommit>` plus file contents, run as argument
   arrays, never shell strings) and calls `pushPatch`. The commit message is
   `Migrate <module> with <pack>`. Emit `gatekeeper.patch_pushed` with `{ branch, sha, files }`.
   Wire the dependency in `packages/crew/src/wiring.ts` where `pushTemplates` is wired.

4. **An empty patch never asks for a pull request.** When the codemod or the Migrator ends with no
   changed files, the pipeline does not call the Gatekeeper. It ends the module with an outcome the
   report already understands that says the module needed no change (use the closest existing
   outcome; if none fits, add `unchanged` to the outcome type, the report and their tests) and emits
   `module_unchanged` with `{ reason: "the patch is empty" }`.

5. **Tests** (no network, no keys):
   - the fake answers 422 for a missing head branch and for head equal to base;
   - `pushPatch` creates the branch, commits added, modified and deleted files, and a second call
     after a crash between the commit and the ref move reconciles without a second commit;
   - the Gatekeeper pushes before opening the pull request, and a restart after the push but before
     the pull request opens exactly one pull request on exactly one commit;
   - an empty patch ends the module as unchanged with no GitHub write;
   - a binary file in the patch parks the module with a reason naming the file.

Run `pnpm lint`, `pnpm typecheck`, and the tests of `packages/tools` and `packages/crew` with
`--maxWorkers=2` (a night runs on this machine; keep memory low).
Do not run the whole Maven fleet or any night. Commit with one short line, for example
`Push the migration commit before opening its pull request`. No body, no trailers.
