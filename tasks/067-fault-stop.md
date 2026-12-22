# Task 067: Stop and restart when the machine is at fault, instead of parking the whole plan

On the night of 2026-12-21 one fault in our own process made every Tirion session fail for five hours and
forty minutes. The controller treated each failure as the module's and parked one module after another.
A crew that is left alone must notice that the fault is its own.

In `packages/crew/src/night.ts` (and the pipeline where the outcome is made):

1. Mark an outcome as a machine fault when the module ended because of the crew and not because of the
   repository: an internal error (`module_error`), or a worker that failed before a session started. Give
   `ModuleOutcome` one optional field for it. A check that refused a patch, a budget stop, a cost cap, an
   approval, a dependency or a failed capture is never a fault.
2. Count machine faults in a row over different modules. A module that ends any other way sets the count
   back to 0. The limit comes from `config/nightly.json` as `maxFaultsInRow` (3), validated by
   `packages/core` like its neighbours.
3. At the limit: emit `controller.fault_stop` with the count, the modules and the first line of the message;
   start no further module; put the faulted modules of that row back so that they are not ended and not
   written as outcomes, and will run again; and end the process with exit code 75, so
   `scripts/supervise.sh` starts it again with the same epoch. The night's own state must survive that as
   it survives any other crash: nothing merged, commented or paid for twice.
4. If the row happens again after such a restart in the same epoch, with the same first line, twice, stop
   the night with the end reason `fault`, exit code 0, park the rest with that reason and `carryOver: true`,
   and let the Clerk write the report as at any other end. The report and the chat message must name the
   fault first. Use the existing chat path of the Clerk; add no new outside call.
5. Add both events to the plain-language log in `packages/core/src/plain-log.ts`, and `fault` to every place
   that lists the end reasons.

Tests beside the code with the stand-ins the night tests already use, no network, no real process kill:

- three faults in a row over three modules stop the run with code 75 and leave the three modules runnable;
- two faults, one normal end, two faults do not stop it;
- the third such stop in one epoch ends the night with `fault` and the rest of the plan is carried over;
- a refused patch, a cost cap and a failed capture never count.

Run `pnpm lint`, `pnpm typecheck` and the tests of the changed files. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.
