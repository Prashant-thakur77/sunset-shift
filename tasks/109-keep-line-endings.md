# Task 109: keep a file's line endings when the recipe or Tirion changes it

Read `AGENTS.md`. Do not commit, do not touch docs, `.env.example` or files under `runs/`, use no
command substitution in commands.

## What is wrong

OpenRewrite takes the line ending for the lines it writes from the whole project, not from the file.
In `aehrc/snorocket` the base version of `NormalisedOntology.java` has only LF. The recipe added one
import and wrote 82 lines of the file with CRLF, so 78 lines came back with the same text and another
ending. SonarQube counted them as new code: the gate failed on duplicated lines (6.3%) and on
coverage, and Tirion could not see why. 13 of 109 repositories of the fleet hold CRLF files.

## What to do

1. In `packages/crew/src/agents/` add a small module `line-endings.ts` (with its test beside it):
   - a pure function `keepLineEndings(base: Buffer, changed: Buffer): Buffer` that returns `changed`
     with the line endings of `base`:
     - `base` has only LF: every CRLF becomes LF. `base` has only CRLF: every lone LF becomes CRLF.
     - `base` is mixed: a line whose text occurs in `base` with one kind of ending only gets that
       ending; every other line gets the ending most lines of `base` have (LF on a tie).
     - `base` has no line end at all, or either side holds a NUL byte: `changed` is returned as it is.
     - Work on bytes, never decode: a file may be Latin-1. A lone CR inside a line is kept. Whether the
       file ends with a line end stays as `changed` has it.
   - `restoreLineEndings(dir, git, baseCommit, files)`: for each path in `files` that exists in the
     base commit and in `dir` as a regular file (never through a symbolic link), reads the base blob,
     applies the function and writes the file only when the bytes differ. Returns the changed paths in
     code unit order. Read the base blobs as bytes: `TreeGit` returns text, so check in
     `packages/tools/src/git` whether a byte-safe runner exists; otherwise read with `latin1` in both
     directions if the runner allows an encoding, or add that option. Local and safe to repeat.
2. Call it in `codemod.ts` after the test and workflow files were put back and before the patch hash is
   taken, for `changedFromBase` with a base commit. Emit `line_endings_kept` with `files` (the
   count) when it changed something, with a plain-log formatter or an entry in the quiet list, as the
   other events have.
3. Call it in `migrator.ts` after `restoreWorkflows` and before `attempt_patch`, when
   `base.kind === "commit"`, with the same event.
4. A file whose only change was its line endings is then no longer part of the patch: the changed
   files and the patch hash must be read after the call.

## Tests

- The pure function: LF base, CRLF base, mixed base, Latin-1 bytes, NUL, no line end, no final line end.
- With a real git repository in a temporary directory as the existing codemod tests make it: a fake
  recipe rewrites half of an LF file with CRLF and adds one import: the patch has the one added line,
  and the event says 1 file. The same through the Migrator's path.
- A second run changes nothing and emits nothing.

Keep every existing test green: `pnpm vitest run packages/crew packages/core`, `pnpm typecheck`,
`pnpm lint`.
