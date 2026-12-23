# Task 179: a baseline of an older base commit is no conflict

Seen today on `spring-security-fundamentals`: the module started again on a newer base commit in the same epoch, was measured for six minutes, and parked with `manifest_conflict: manifest for ... at d1029b8f... already stored with hash eff97f06...`. The stored file in `runs/<epoch>/manifests/` belonged to the base commit 031f9f52, not to d1029b8f.

`storeManifest` in `packages/crew/src/agents/characterizer.ts` refuses when the existing file has another key. The memory gate is keyed by repository, module and base commit, so it protects each base commit on its own.

1. When the existing file's key names the same repository and module and another base commit, the new manifest takes its place: the old file is kept beside it as `<slug>.<first 9 characters of the old base commit>.json` (temporary name, then rename; a crash at any point leaves either the old state or the new one, and a second run finishes it), and `manifest_superseded` is emitted with both base commits, if the function's callers can emit; otherwise return the fact and let the caller emit it. The same base commit with another hash stays a `ManifestConflictError`, and so does a file of another repository or module.
2. The error text names the base commit of the stored file when it differs from the new one.
3. Check the readers of this folder: `loadStored`, `restoreManifest`, `gatekeeperChallenge` and whatever lists the folder must not take the kept file for the module's manifest. A reader that finds tonight's file for another base commit than its own treats it as not present and not as tampered.
4. `<module>.package-before.json` and `<module>.migration-before.json`: check that they are not used for another base commit than their own.

Tests in the neighbouring test files: another base commit replaces and keeps the old file; the same base commit with another hash still conflicts; `restoreManifest` for the old base commit does not return the new file.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
