# 094: one failed question must not end the night

In a rehearsal the network was gone for a moment while the first modules reached the Migrator.
`tirion vortex status` exited 1, once. `vortexGate()` in `packages/tools/src/tirion/worker.ts` keeps its
first answer for the whole night, so every module was parked with `tirion_misconfigured: the night does
not start: tirion vortex status exited 1`, and nothing said why. Seconds later the command answered as
always. A night of 156 repositories must survive this.

1. `vortexGate()` keeps an answer only when it is `pass` or `warn`. A `fail` is asked again: up to 3
   tries, waiting 5 s and then 20 s (injectable, so tests do not wait). Callers that ask at the same
   time share one round. A `fail` after the last try is given to the callers of that round and is not
   kept, so the next module asks again.
2. Tell two causes apart in `checkTirion()` (`packages/core/src/preflight.ts`) or beside it. The command
   ran and answered about the settings (`Vortex is off in the settings`, `no SonarQube connection`, `no
   SonarQube project`, a refused token): a misconfiguration, no second try, as today. Anything else (a
   timeout, `could not check`, `could not reach`, a connection or DNS error, or an exit code with a text
   nobody knows): it could not be asked.
3. A task whose check "could not be asked" after the last try does not end as `misconfigured` with
   `stopNight`. It ends the way the crew treats a machine or network fault: the attempt is not counted
   and the module is tried again under the existing limit for such faults (`maxEnvironmentRetries` and
   what follows it today). Use the existing outcome for that; do not invent a new state.
4. The message says why: the last non-empty line of the command's own output that is not a `next:`
   hint, redacted and cut to 200 characters. It appears in `tirion.vortex_checked`, in the evidence and
   in the preflight result.
5. Look for the same pattern elsewhere in `packages/crew/src` and `packages/tools/src`: an answer from
   outside (a command, GitHub, SonarQube, Gitar, a token, a tool list) kept for the night when it is a
   failure, as `??=` on a promise does. Fix each one so that a failure is not kept, with a test. List
   what you found and what you left in the final text.
6. Every new event kind needs a sentence or a place in the quiet list in
   `packages/core/src/plain-log.ts`. A second try is one line in the plain log.
7. Tests beside the code: one failure and then a warning gives a normal night; three failures give a
   retry and not `misconfigured`; the module after that asks again; settings that are off still stop as
   today with no second try; two callers at once start one command; no secret in the message.
8. Run the tests of the files you changed and `packages/core/src/plain-log.test.ts`, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run. Do not
run the real `tirion` command.
