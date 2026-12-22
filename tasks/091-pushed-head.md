# 091: the gates are asked about the commit that was pushed

In the rehearsal of 22 December the gatekeeper pushed a patch to an open pull request
(`gatekeeper.patch_pushed`, sha `47e76c87...`, 12:53:48) and two seconds later asked GitHub for the
pull request's head (`gatekeeper.round`, 12:53:50). GitHub still answered with the old commit
`88b9c906...`. The crew then read the failed scan of the old commit and waited for a Gitar review of
it that never comes ("review threads are for another head"), until the time limit.

`packages/crew/src/agents/gatekeeper.ts`, `packages/tools/src/github/client.ts`:

1. After a push, the first round uses the pushed commit. `pushPatch` returns its sha to
   `gatekeep`. When the pull request's head is another commit, the crew asks again every few seconds
   (injected clock and sleep) for up to two minutes, until the head is the pushed commit or a newer
   one that contains it (`contains` in the GitHub client). A replayed push of an earlier run may lie
   behind the head for a good reason, such as an update of the branch: the containing head is used.
2. When two minutes were not enough, the module does not wait for gates on the wrong commit: it
   parks as a fault of the machine with "GitHub does not show the pushed commit on the pull request
   yet", so it is tried again like other machine faults.
3. Later rounds, and anything else in the crew that reads a head right after a write (the test pull
   request, the branch update before a merge, `chooseBase`), get the same care where they need it.
   Say in the final text which places you checked and what you found.
4. While the gates are waited for, a head that changes on the pull request ends the wait of that
   round and starts the next one with the new head, if this is not the case already.
5. A `CrewEvent` `head_waited` with the seconds waited when the first answer was old, and a plain
   sentence for it in `packages/core/src/plain-log.ts`.
6. Tests for each point. Run the tests of the files you changed with `pnpm exec vitest run <files>`,
   then `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
