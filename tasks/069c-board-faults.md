# 069c: Five faults on the Night Control board

Files: `packages/dashboard/public/{app.ts,logic.ts,style.css,index.html}`, `packages/dashboard/src/night.ts` and their tests. Change nothing else. Do not commit.

Seen at 1440 px and 390 px on the stored night 2026-12-21 (`~/.cache/sunset-shift/wt/night/runs/2026-12-21/events.jsonl`, read only).

1. **Station names do not stand over their stations.** The nine ticks run from x=297 to x=698 in steps of 50, the nine names from x=235 to x=698 in steps of 58. A lamp at Tirion reads as "Pull request". Place each name with the same coordinates as its tick (same column, same inset, same `(station / LAST_STATION) * 100%`), centred on it. Neighbouring names must never overlap at any width from 900 px up: make the track column wider, and if needed set alternate names on two rows. Prefer a wider track (the cause column can be narrower).
2. **It counts 150 modules, the report counts 114.** 27 of the extra ones come from worktree events (`worktree_created`, `worktree_reused`, `worktree_kept`), whose `repo` is a worktree directory name without a `/` (for example `sunset-shift-fleet_xsync-9bd2085aa2`) and whose `module` ends in `:characterize`. They are not modules: never make a module from them. The other 9 have only a `dispatcher.done` event: they were finished on an earlier night. Leave them out of the total, the counts and the "not started" list; say it once in quiet text below the board: `9 modules were finished on an earlier night`. The total for that night must be 114.
3. **Counted lamps are blank.** A lamp that stands for several modules (`lamp count`) shows an empty rounded square. It must show its number, dark on the lamp's colour, at every width. Look for a CSS rule that hides or recolours the text.
4. **Lamps standing beside each other at the Yard leave the track** on the left and at 390 px are cut by the screen edge. Keep every lamp inside the board.
5. **An unhandled rejection in `app.test.ts`**: `#log is missing`, thrown by `renderLog` from `addRow` in `play`, after the test's document is gone. Vitest exits 1 although all tests pass. Let a replay be stopped (for example an `AbortSignal` or a run counter that `play` checks after each `wait`), stop it when another night is chosen or the page goes away, and stop it at the end of the tests.

Tests: one for each of 2 (worktree events make no module; a module with only `dispatcher.done` is counted apart), 3 (the count is in the lamp's text) and 5 (a stopped replay writes nothing more).

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/dashboard packages/report` all exit 0, with no "Unhandled" in the output.
