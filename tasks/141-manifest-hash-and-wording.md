# Task 141: a timing never changes the manifest hash, and the approval wording is exact

## 1. The manifest hash (`packages/challenger/src/manifest.ts`)
`buildSeconds` (task 123) is part of the manifest, and `manifestHash` hashes the whole manifest. The store in
`packages/core/src/manifest-memory.ts` is write-once: a second capture of the same module at the same commit that
takes 41 seconds instead of 40 now throws `ManifestConflictError`. A capture must stay repeatable.

Wanted: `manifestHash` leaves `buildSeconds` out. Two manifests that differ only in `buildSeconds` have the same hash, a manifest with it
and one without it too, and any other difference still changes the hash. Say so in the doc comments of `buildSeconds` and
`manifestHash`. The loader that compares a stored hash keeps working for old and new files.

Tests in `manifest.test.ts` next to the file: those three cases. One test for `storeManifest` in
`packages/crew/src/agents/characterizer.test.ts`: storing the same capture twice with another `buildSeconds` is a no-op, not a conflict.

## 2. The wording of approvals and outside merges
The crew cannot know who pressed the button: the owner or somebody (or something) acting for the owner. So no text may say "a person".
- `Refused by a person` (`packages/report/src/facts-needs.ts`, `packages/dashboard/src/night.ts`) becomes `Refused at approval`.
- `merged by a person on GitHub` (`packages/core/src/plain-log.ts`, `packages/report/src/render.ts`, `packages/crew/src/pipeline.ts`)
  becomes `merged on GitHub, outside the crew`.
- `merged by a person: ...` and `merged by a person at another head: ...` in `packages/crew/src/pipeline.ts` become `merged outside the crew: ...` and
  `merged outside the crew at another head: ...`.
- Look for the same words in the other source files of `packages/` and change them in the same way. Doc comments may stay.
- If code compares any of these texts (a `startsWith`, a pattern, a cause table), it must accept the old text too, because
  the logs of earlier nights hold it. The stored value `person` of `mergedBy` stays as it is.
- Do not touch anything under `runs/` or `docs/`.
Update the tests that hold the old words. Add one test that a log of an earlier night with the old text is still read the same way, if code compares it.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
