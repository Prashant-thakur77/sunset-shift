# Task 172: match the programs before the limit cuts the list

Review finding on the check `program_start`. `checkPrograms` in `packages/challenger/src/program-check.ts` calls `findPrograms(moduleDir, Math.max(2, before.length))`. `findPrograms` sorts and cuts the list before anything is matched, so with more
archives in the new build than the limit, the one that belongs to a program of the old build can be missing. The check then says "the new build no longer has it" and a program that no longer starts goes through.

Read all archives on the new side and match them; the number started stays bounded by the programs of the baseline. The old side keeps its limit of 2. When the old side leaves programs out because of the limit, `program_start_before` and the check's detail say how many were not started, so nobody
reads the result as "all of them": keep that number in the baseline if it is needed there (optional field, absent in stored ones).

Tests: an old build with two programs and a new one with three archives where the matching one sorts last (it is started, and refused when it ends); an old build with three programs says that one was not started.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
