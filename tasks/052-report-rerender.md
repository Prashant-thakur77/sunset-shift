# Task 052: render a stored night's report again with the current renderer

Repository clone: the current working directory, based on main. Do not push.

`pnpm sunset report --epoch <date> [--post-issue]` (`packages/crew/src/report-command.ts`) reads
`report.saved.json` and writes `report.md` and `report.chat.txt` from `saved.rendered`, the text
rendered during the night, and posts `rendered.markdown` as the issue. So a renderer fix never
reaches a stored night. The 20 December report still shows a home-folder path inside
`-Djava.io.tmpdir="..."` in a park reason, although `escapeMarkdown` now hides it (PR #64).

1. Render every output (html, text, chat, markdown) from `saved.facts` and `saved.summary` with the
   current renderer (`renderAll` or what it calls), both for the files and for the posted issue,
   with the issue link where it is known, as the html and text already are today. Keep
   `report.saved.json` unchanged: it is the stored night.
2. If the saved facts cannot be rendered (an older format, a render error), fall back to
   `saved.rendered` as today and emit one event saying so (add its plain-log line in
   `packages/core/src/plain-log.ts` and a test there, as for other events).
3. Tests in `packages/crew/src/report-command.test.ts`: a saved report whose `rendered.markdown`
   holds a local path inside `-Djava.io.tmpdir="/home/u/x"` while its facts hold the same reason;
   the written `report.md` and the posted issue body do not contain `/home/u`; the fallback case.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit
(the plain-log test in `packages/core` is part of `pnpm test`). All must pass. Then commit with:
`git commit -m "Render a stored night's report with the current renderer"`
