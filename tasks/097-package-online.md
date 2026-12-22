# 097: the old build may download what packaging needs, and two smaller capture faults

A rehearsal on 22 December parked `enumstatemachine` with `environment: 3 environment retries, more than
2`, with a good patch in hand. The packaging check builds the base commit with `mvn -o package
-DskipTests` (`packageBaseline` in `packages/crew/src/wiring-gates.ts`, `runPackage` in
`packages/challenger/src/packaging.ts`). Nothing ever ran `package` online for that repository, so the
plugins of that phase (jar, war, shade, install) are in no local repository, Maven says so, and the
result has `cause: "environment"`. The Migrator retries the module, the same thing happens, and the
module is parked. The result is not kept, so it can never get better. Most repositories of the fleet
would end like this.

1. **The base commit's packaging build is online**, as the other builds of the old code are, so it fills
   the crew's Maven repository with what the phase needs. It stays in the file sandbox. `runPackage` gets
   an option for it; the default stays offline.
2. **The head commit's packaging build** runs offline first. If it is `not_run` only because an artifact
   is missing (`OFFLINE_MISSING`), it runs once more online, in the sandbox, and that result counts. A
   patch may raise a plugin version that was never downloaded. Say in the event that it ran again.
3. **An artifact that is still missing after an online build is not a fault of the machine.** The check
   is `not_run` with the reason and without `cause: "environment"`, the baseline is kept like any other
   finished one, and the module goes on with its other checks, as it does today when the old code does
   not package. A full disk, a killed process, a lost network and the like stay environment causes: look
   at what an online Maven prints when it has no network (`Could not transfer artifact`, `Unknown host`,
   `Connection refused`, `Network is unreachable`), and keep those as an environment cause.
4. A packaging check that was `not_run` for a reason of the machine must not alone use up the module's
   environment retries when every other check passed: after one retry the module goes on with the check
   reported as `not_run`. Look at how `challenge_environment` is decided in
   `packages/crew/src/agents/migrator.ts` and `codemod.ts` and make the smallest change. The merge gates
   and the report must show that packaging was not checked.
5. `tokenize()` in `packages/challenger/src/java-source.ts` refuses a file that holds only comments and
   whitespace with `not parsed completely: inconsistent token offsets`, because the parser returns a
   token without an offset (end of file). One such test file parked the whole repository `CoCoTemp`. A
   source that is only a gap (`isGap`) has no tokens: return an empty list before parsing. A file that
   ends inside an open comment is still refused. Make sure the callers handle a file with no classes.
6. `cannot capture: Maven exited 1 on the old JDK with no failing test`
   (`packages/challenger/src/manifest.ts`) does not say why. Add the first `[ERROR]` lines of Maven's
   output, redacted and cut, as `errorLines` gives them, and `; end of Maven output:` with the tail when
   there is none.
7. Tests beside the code for each point, with a fake Maven runner: the base build has no `-o`; the head
   build retried online once and only for a missing artifact; a still missing artifact keeps the
   baseline and has no environment cause; no network keeps it; one environment `not_run` of packaging
   alone does not park the module; a comment-only file and an empty file; the error lines in the message.
8. Run the tests of the files you changed, `packages/crew/src/agents/migrator.test.ts`,
   `packages/crew/src/agents/codemod.test.ts`, `packages/crew/src/wiring-gates.test.ts`, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run. New
event kinds need a sentence or a place in the quiet list in `packages/core/src/plain-log.ts`.
