# Task 182: the library checks work for a part of a multi-module project, and a skipped one is named

Seen today on `TLVCodec` (parent with three modules, patch in the parent POM). The patch keeps Spring
5.2.3, which cannot read Java 17 classes, and the check for it did not run:

    module tlv-spring-boot-starter: the test class path could not be read: ... 'parent.relativePath' points at wrong local POM

`withFramework` and `withLibraries` in `packages/challenger/src/challenge.ts` pass a `classpathOf` that
calls `prepareWorkCopy(join(worktree, moduleDir), ...)`. That copies the part's folder alone, so Maven
does not find the parent POM above it. The merge request then asked a person to approve and did not say
that the check had not run.

## Change

1. In both functions, `classpathOf(moduleDir)` first uses `childCopy(seen.copy, moduleDir)` from
   `children.ts` when `seen.copy` is there: the one Maven run of the root's copy wrote a class path file
   for every module. Only when there is no copy or no such file does it fall back to `prepareWorkCopy`
   as today. Share one helper between the two functions; do not write it twice.
2. `packages/crew/src/agents/gatekeeper.ts`: `notChecked` names only `package`, `golden` and `fuzz`. Add the
   framework check, the libraries check and the program start check (import their name constants from
   the challenger package, export them there if needed) when their status is `not_run` and the reason is
   a real gap. "Nothing to check" is no gap: `the module has no program`, `no production class lets Spring
   scan for classes`, `no jar of the class path holds Spring's ClassReader` and what the libraries check says
   in the same situation. If the check result does not tell the two apart, add an optional marker to
   the check (for example `applies: false`) where the "nothing to check" results are made, and use the
   marker; do not compare texts.
3. The reason of an approval request that names the SonarQube and Gitar results also names those gaps in
   a few words, for example `not checked: framework_reads_classes`. Find where the reason is built.
   Check that nothing compares the whole reason text to recognise an earlier request; if something
   does, leave the reason as it is and write that in your final answer.

## Tests

In the neighbouring test files: a part of a multi-module project gets its class path from the root's
copy and Maven is not called again; without that file the fallback runs; the Gatekeeper names a
framework check that did not run and does not name one that had nothing to check; the approval reason
holds the gap.

## Limits

- Strict TypeScript, no `any`. No attribution lines. Tests make no network calls. Change nothing else.
- No command may take more than 90 seconds: run only the neighbouring test files, `pnpm lint` and
  `pnpm typecheck`.
