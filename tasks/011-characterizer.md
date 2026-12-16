# 011 Characterizer

Read `docs/plans/build.md`, and the failure-memory and write-gate parts of `vendor-docs/omega/docs/public-docs` (search for `writeGate` and `verifiedClaims`). Depends on 008, 009 and 010.

## Build, in `packages/crew/src/agents/characterizer.ts`

1. For each module, capture the manifest on the old JDK at the base commit: inventory, golden outputs, mutation score and the keys of SonarQube issues already open. Lock it and store it in Omega memory behind a write gate, and as a file under `runs/<epoch>/manifests/`.
2. The manifest is written once for a module and base commit. The Migrator gets a read-only copy. A second capture with a different result is an error, not an update.
3. A module with too little line coverage (limit in `config/`, default 40%) first gets characterization tests. Tirion writes them with the `test-keeper` agent on a separate branch and pull request. That change may only add test files, must pass on the old JDK, and must merge before migration starts. The manifest is captured after that merge.
4. A module whose build fails on the old JDK is `skipped` with the first error as its reason. It is not migrated, because there is nothing to compare with.

## Accepted when

- Editing a stored manifest, in memory or on disk, stops the module with a clear error.
- A kill during capture leads to one complete manifest after restart.
- A test-keeper patch that touches a file outside the test tree is refused.
- The low-coverage path is tested from end to end with a fake Tirion.
