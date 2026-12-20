# Task 042: count the newline after an unterminated literal in the annotation depth scanner

Repository clone: the current working directory, based on main. Do not push.

The Gitar review of pull request #51 found this in `annotationDepth` in
`packages/challenger/src/inventory.ts`: when a single-line string or character literal has no
closing quote, `skipQuoted` stops with `i` on the newline, and the caller then does `i++`, which steps
over that newline without counting it. Every later line number in the scan is then one too low, so
the `InventoryError.line` and the line in the message of a file over `MAX_ANNOTATION_DEPTH` can name
the wrong line. Such a file does not compile, so only the reported line is wrong.

Fix it so the newline is left for the main loop to count, and the caller steps past a closing quote
only. Add a test: a file with an unterminated string literal on one line and an annotation nested
over the limit a few lines later reports the line of that annotation exactly. Keep every other
behaviour unchanged.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with:
`git commit -m "Count the newline after an unterminated literal in the annotation scanner"`
