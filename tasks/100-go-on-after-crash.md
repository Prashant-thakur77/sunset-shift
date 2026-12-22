# 100: after a crash a module goes on where it stood, not from the start

On 22 December the crew was stopped while `Just-Evaluator` waited for SonarQube and Gitar with Tirion's third
patch. After the restart Omega found the durable run's tool step `started`, called its effect indeterminate and
failed the run, as it must. The night controller then submitted a second run
(`controller.resubmitted`, attempt 2), and that run started at the beginning: the behaviour was loaded, the
codemod ran again over the worktree, a codemod-only patch was pushed over Tirion's, and three paid attempts were
gone. Nothing was sent twice, but work was repeated.

The worktree is already kept on such a restart (`worktree_kept`, `keptFor: "same_epoch_restart"`), the Migrator
has its journal (`migrator-attempts.jsonl`: started attempts, evidence, final result) and every outside write goes
through `effect()`. What is missing is the pipeline's own place.

1. `packages/crew/src/pipeline.ts` keeps a checkpoint per module in the night's run folder: one JSON file, written
   through a temporary file and a rename. It holds the epoch, repo, module, pack, base commit, manifest hash, the
   stage, and what `run()` needs to go on: patch hash, verdict, patch source, worker session id, attempts,
   environment retries, residue, restored workflow files, the refusals sent back to the Migrator with their
   attempt, and the loop count. Two stages:
   - `migrate`: the codemod is done and left residue or refusals, or a gate sent the patch back. Written before
     the Migrator starts and before each new round of `migrateLoop`.
   - `gates`: a patch passed the Challenger and goes to the Gatekeeper. Written before `mergeStep`.
2. At the start of `run()`, when the module is not `carried` and a checkpoint of the same epoch, pack, base commit
   and manifest hash exists, go on from it:
   - `gates`: only when the worktree's present patch hash equals the checkpoint's. Then `mergeStep` with the stored
     verdict, whose steps are reconciled as today.
   - `migrate`: into `migrateLoop` with the stored evidence. The Migrator's journal says what the attempts did.
   Emit `resumed_from_checkpoint` with the stage, the attempt and the patch hash. The spend and the attempt
   counters go on, they do not start again.
   Anything that does not match, a damaged file, or a worktree that was made new: start from the beginning, as
   today, and emit `checkpoint_not_used` with the reason. Never go on with a patch the Challenger did not accept.
3. A module that ends (`merged`, `refused`, `parked`, `skipped`) removes its checkpoint. A module that is put back
   because the network was gone (`controller.network_put_back`) goes on from it too.
4. The module must behave the same without a crash. The kill tests and the chaos scripts must still pass; look at
   `packages/crew/src/*kill*`, `scripts/judge-kill.sh`, `scripts/chaos-soak.sh` and what they count.
5. Sentences in `packages/core/src/plain-log.ts`: `goes on at the gates with the patch of attempt 3; nothing before
   it is done again` and `goes on with the Migrator at attempt 2`; and for the unused checkpoint the reason.
6. Tests beside the code: killed at the gates with a Migrator patch, the second run calls neither the characterizer,
   the codemod nor the Migrator and merges; killed during the Migrator, the second run does not call the codemod;
   a changed worktree, another base commit, a damaged file each start over; the counters go on; the file is gone
   when the module has ended; a carried module ignores it.

Rules: strict TypeScript, no `any`. No network in tests. Do not touch `config/`, `docs/`, `.env.example`, `.tirion/`
or the README. No command substitution in shell commands. Run the tests of `packages/crew` and
`plain-log.test.ts`, then `pnpm typecheck` and `pnpm lint`. Do not commit.
