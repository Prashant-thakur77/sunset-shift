# Task 184: a sentence for the opened library probe

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet
list") fails: `libraries_probe_opened`, emitted in `packages/challenger/src/class-reader.ts`, has neither.
Treat it as `framework_probe_opened` is treated in `packages/core/src/plain-log.ts` (same place, same style),
and add it to the same tests as that one, if there are any.

The Guice failure text holds `unnamed module @7137feef`: the number differs in every run, so the same
fault never reads the same twice. In `libraryEvidence` of `class-reader.ts` remove ` @` followed by hex digits
after `unnamed module`, and test it.

Only these files and their neighbouring tests. Strict TypeScript, no `any`, no attribution lines. No
command may take more than 90 seconds: run only the two neighbouring test files, `pnpm lint` and
`pnpm typecheck`.
