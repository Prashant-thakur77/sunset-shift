# Task 176: a module approved on an earlier night finds its baseline

Seen today on `ph-xpath2`: approved by a person on the night of 22 December, carried into today's run, SonarQube and Gitar passed again, and then the Gatekeeper stopped with `ENOENT ... runs/2026-12-23/manifests/com.helger_ph-xpath2-049cf3678d.json`. The file is in `runs/2026-12-22/manifests/`.

`manifestForGate` in `packages/crew/src/pipeline.ts` restores it (`restoreManifest`), but only when `deps.contexts?.characterizer` is set. `packages/crew/src/wiring.ts` builds `contexts` with `codemod` and `triage` only, so in a real night the step returns at once and says nothing.

1. The wiring gives the pipeline what `restoreManifest` needs: the manifest memory (the same `createManifestMemory(sunsetPath(["memory", "manifests.json"], env))` that `characterize` below it uses, built once) and `runDir`. Give it to the pipeline as its own small dependency (for example `manifestStore: Pick<CharacterizerContext, "memory" | "runDir">`), and do not
   set `contexts.characterizer` for it: that context also decides which characterizer runs.
2. `manifestForGate` uses this dependency, and `contexts.characterizer` as before when it is absent. When neither is set it emits `manifest_store_missing` so that the gap can be seen.
3. The gate also reads `<module>.package-before.json` and `<module>.migration-before.json` from tonight's folder (`packages/crew/src/wiring-gates.ts`). Check what happens when they are missing for such a module: if they are measured again on the base commit, leave them; if the check is left out or fails, measure them again.

Tests: in the neighbouring test file of the wiring, a carried and approved module whose manifest lies only in an earlier epoch's folder is restored through the real `pipeline` dependencies of the wiring (with a temporary `runs` folder and memory file, no network); `manifest_restored` names the epoch. In the pipeline's test, the event for a missing store.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
