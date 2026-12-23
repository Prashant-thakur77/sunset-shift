# Task 213: Format the scan package

`pnpm lint` fails on formatting only, in `packages/crew/src/scan-command.ts` and `packages/npx/package.json`.

Run `pnpm format`, then `pnpm lint`. Lint must pass with no other file changed. Change no behaviour and
write no other code. No command may take more than 90 seconds.
