# Task 072: The mutation check runs whenever it can

On the night of 21 December the mutation check (`pit`) ran on 2 of 11 patches and was `not_run` on 9. The
causes, from `events.jsonl`:

- `junit-platform-launcher-<version>.jar is not in the local Maven repository` (4) and `pitest-1.17.4.jar is not
  in ...` (3): a jar the check needs had not been fetched when the baseline was measured, or when the patch was;
- a `not_run` baseline is kept in the module's manifest and copied from night to night, so one missing jar
  on the first night means the check never runs for that module again;
- `lstat '<clone>/target'` ENOENT while making the work copy (2);
- PIT itself failed on the old build (2): `DefaultCoverageGenerator.calculateCoverage`. Not part of this task.

Change, in `packages/challenger/src` and `packages/crew/src/agents/characterizer.ts`:

1. When a jar of `pitJars()` is missing, fetch it once with the pinned dependency plugin (`dependency:get`,
   the same plugin version, Maven settings and environment as the other Maven calls of this package, argument
   array, time limit, `-Dtransitive=false`), then look again. If it is still missing the check is `not_run`
   with the reason it gives now. Two checks that miss the same jar at the same moment must not break each other. The
   fetch emits an event. In tests the fetch is injected; no test uses the network.
2. A `not_run` PIT baseline, or a `not_run` behaviour baseline as a whole, that came from the machine (a missing
   jar, a missing directory, a class path that could not be read) is measured again on the next night, on the same
   base commit with the old JDK, instead of being copied for good. Mark such a baseline with
   `cause: "environment"` when it is written, and recognise the reasons of the old manifests listed above, which
   have no mark. The frozen test inventory and the golden outputs that were recorded stay exactly as they are:
   only what was `not_run` is filled in. The manifest gets its new hash through the same path a new manifest
   goes through (read `ManifestTamperedError` and how the memory record is written before deciding how), and an
   event `manifest_remeasured` names what was filled in. At most one new measurement per module and night. A baseline
   that is `not_run` for a reason of the repository itself (the suite is not green, no classes, PIT ran past its
   time limit) is not measured again.
3. Find the `lstat .../target` failure: the work copy must not fail because a directory disappeared or was never
   made. Decide from the code whether the module has to be built first there, or the missing directory is simply empty.
4. `scripts/prime-maven.sh` is unchanged.

Tests beside the code: a missing jar fetched and the check run; a fetch that fails; an old manifest with
`pitest-1.17.4.jar is not in the local Maven repository` filled in, the inventory and golden outputs byte for byte
the same, and the memory record matching the new hash; a baseline that is `not_run` for a reason of the repository
left alone; the missing `target`.

Run `pnpm lint`, `pnpm typecheck` and the tests of `packages/challenger` and of the characterizer. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file. If a new event kind needs a
line in `packages/core/src/plain-log.ts`, write it as a plain sentence. Add a row to `docs/deviations.md` only if
an installed tool differs from the plan.
