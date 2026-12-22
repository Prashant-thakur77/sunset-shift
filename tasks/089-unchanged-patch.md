# 089: an unchanged patch does not wait for the gates again

When SonarQube or Gitar refuses a patch, the Migrator gets a new attempt. Sometimes Tirion answers
that nothing should change and leaves the patch as it was. The crew then pushes the identical patch
and waits for the scan and the review again, several minutes, for the answer it already has.

1. Find where the pipeline goes from the Migrator back to the gatekeeper. When the new patch hash is
   the hash the gates refused last for the same base commit, and the refusal came from a gate's
   finding (not from a timeout, a missing verdict or a machine fault), nothing is pushed and no gate
   is waited for. The attempt counts, a `CrewEvent` `unchanged_patch` is written with the hash and
   the gate, and the Migrator gets one more attempt whose evidence says: the patch did not change, the
   finding still blocks the merge, with the finding's text and Tirion's own last answer as data.
2. When the next attempt again leaves the same patch, the module parks with a reason that names the
   gate, its finding and "Tirion left the patch unchanged twice". A person reads this in the Morning
   Report, so write it as a plain sentence.
3. An approval that is waiting is not affected. A patch that differs in anything goes the normal way.
4. `packages/core/src/plain-log.ts` gets a plain sentence for `unchanged_patch`.
5. The limits of attempts and budget stay the only limits; this may only end earlier.
6. Tests for each point. Run the tests of the files you changed with `pnpm exec vitest run <files>`,
   then `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
