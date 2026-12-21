# Task 050: hide local paths that follow `=` or a quote in the report Markdown

Repository clone: the current working directory, based on main. Do not push.

The 20 December morning report, rendered by `pnpm sunset report --epoch 2026-12-20`, shows this in a
park reason (from Maven output) in `report.md`, which is posted as a public GitHub issue:

    Picked up JAVA\_TOOL\_OPTIONS: -Djava.io.tmpdir="/home/<user>/.cache/sunset-shift/maven-runs/run-1/tmp"

`isLocalPath` in `packages/report/src/render.ts` only tests whether a whole space-separated word
starts with a path (after leading quotes or brackets), so a path after `=`, `:` or a quote inside a
word is kept.

1. In `packages/report/src/render.ts`, replace an absolute local path (Unix `/x`, `~/`, or a Windows
   drive `C:\` / `C:/`) that starts anywhere inside a word right after `=`, `:`, `(`, or a quote
   (`'`, `"`, `` ` ``) with `<local path>` (escaped as `\<local path\>` in Markdown text, as today),
   keeping the characters before it, and any closing quote, bracket or `,;.` after it. Example:
   `-Djava.io.tmpdir="/home/u/x/tmp"` becomes `-Djava.io.tmpdir="\<local path\>"`. A word that is
   only a path keeps today's behaviour.
2. Do not treat URLs as paths: `https://host/a`, `http://...`, and `scheme://` in general stay links
   or text as today (the `//` after `:` is not a local path). Repository names like
   `sunset-shift-fleet/nalu` and Maven coordinates like `org.x:y` are not paths.
3. Apply the same rule in both places `isLocalPath` is used in `markdownBlock` and `escapeMarkdown`.
4. Tests in `packages/report/src/render.test.ts` (or the existing test file for this function): the
   `-Djava.io.tmpdir="..."` case above; `--file=/tmp/a.log`; `path:/home/u/a`; a word `'~/x'`; a
   Windows `dir=C:\Users\u\x`; and that `https://github.com/a/b`, `sunset-shift-fleet/nalu`,
   `org.eclipse.keti:acs` and `1/2` are unchanged.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Hide local paths inside words in the report"`
