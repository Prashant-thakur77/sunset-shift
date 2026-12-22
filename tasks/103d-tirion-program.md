# 103d: Ask Vortex through the same Tirion the crew runs

`checkTirion` in `packages/core/src/preflight.ts` (about line 361) runs `tirion vortex status` by name,
while the crew starts Tirion from `TIRION_BIN` when it is set (`packages/crew/src/wiring.ts`, about line
517). On a machine whose `PATH` has no `tirion` (the benchmark's inner night, a systemd unit) the check
says "tirion vortex status could not be started", and every module that needs Tirion ends as a machine
fault, although Tirion works.

1. `checkTirion` uses `TIRION_BIN` when it is set and not empty, else `tirion`, for every command it
   runs, in the pre-flight and in the worker's `vortexGate`. One helper in `packages/core`, used by
   `wiring.ts` too, so there is one rule.
2. When the program cannot be started at all, the message names the program that was tried and
   `TIRION_BIN`, and this is a setting, not an outage: it is not asked again with waits.
3. Tests: with `TIRION_BIN` set the runner gets that path; without it `tirion`; a program that cannot be
   started gives one call and the new message.

Rules: do not commit, do not edit `docs/` or `.env.example`, no command substitution. Run only the
test files you touch, then `pnpm typecheck` and `pnpm lint`. Keep the change small.
