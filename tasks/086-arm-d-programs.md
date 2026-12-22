# 086: arm D finds Maven, and a machine fault is not a result

Arm D of the evaluation (`eval/arms/crew.ts`) starts the night with `PATH` set to the fixed system
folders. On a machine where Maven is below the home folder the crew cannot build: the module ends as
`capture_failed: build sandbox: program not found: mvn`, no outcome file is written, and the cell
gets `infra_failure: null` with the note `crew states: none`. It would be scored as a failed
migration, which is wrong.

1. `childPath()` adds `<MAVEN_HOME>/bin` after the system folders when `MAVEN_HOME` is set. It must
   be an absolute path of a folder that holds an executable `bin/mvn`; anything else is an error
   that names the variable and not its value.
2. Before the night starts, arm D checks that `mvn` is found on that path and that Tirion is
   (`TIRION_BIN`, absolute, or `tirion` on the path). If not, the cell ends as an infrastructure
   failure that says which program is missing. No night is started.
3. After the night: when no module of the repository has an outcome, or the only outcomes are
   machine faults (see how `machineFault` and the held row of `packages/crew/src/night.ts` work, and
   the `module_parked` events), the cell is an infrastructure failure with the reason of the last
   parked module. A module that the crew refused or parked because of the code is a normal result.
4. In the crew, "build sandbox: program not found" is a fault of the machine. Check that the run is
   treated as one everywhere `runMaven` is used, the characterizer included, and add a test if not.
5. Tests for each point. Existing tests of `eval/arms` keep passing.
6. Run `pnpm exec vitest run eval packages/crew/src/agents/characterizer.test.ts
   packages/challenger/src/sandbox.test.ts`, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
