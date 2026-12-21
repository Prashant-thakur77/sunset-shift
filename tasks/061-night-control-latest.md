# Task 061: Night Control opens on the night that was written to last

Night Control (`packages/dashboard`) opens on `epochs[0]` from `/api/nights`, and `listEpochs` in
`packages/dashboard/src/night.ts` sorts the run folders by name, newest date first. The night clone
also holds folders for test nights with later dates (`runs/2026-12-30`, `2026-12-28`, `2026-12-27`),
which the launcher seeds with manifest files the crew needs. So during the 21 December night the
page, and every approval link sent to chat (they point at the dashboard's `/`), opens on the
2026-12-30 test night instead of the night that is running.

Change `listEpochs(runsDir)` so the first entry is the night most recently written to:

1. Order the epoch folders by the modification time of their `events.jsonl`, latest first.
2. Folders with no `events.jsonl` (seeded folders holding only manifests) come after every folder
   that has one.
3. Equal times, and the folders without an events file, keep the current order: date name, newest
   first (`compareCodeUnits`).
4. Keep the signature (`string[]`) and the folder filter (`EPOCH_PATTERN`, directories only). Update
   its doc comment and the `/api/nights` description if one exists.
5. An address with `?epoch=YYYY-MM-DD` keeps working as now.

Tests beside the code (`packages/dashboard/src/night.test.ts`, temporary folders under the test's
own temp root as the existing tests do, `utimesSync` to set times, no network):

- a folder with a later date name but an older `events.jsonl` comes after a folder with an
  earlier date name and a newer `events.jsonl`;
- a folder without `events.jsonl` comes after both, even with the latest date name;
- two folders with the same events time keep date order, newest first.

Check `packages/dashboard/src/server.test.ts` (it asserts the `/api/nights` body): if its folders
have no events files or equal times, it should still pass; change it only if the new order makes it
fail, and say why.

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run packages/dashboard` (never watch mode). Lint
may report `.design/palette-check.mjs`, which is not part of the repository: ignore only that file.

Commit with the message `Open Night Control on the night written to last`.
