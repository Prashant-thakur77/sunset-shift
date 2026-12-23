# Task 166: the network tests wait for each other instead of for 30 ms

`packages/crew/src/night.network.test.ts`, "puts back three running modules while the network is gone, then ends them normally", failed once in CI: two modules were put back, not three. The helper `faultsFirst` waits 30 ms and
assumes that all three modules are running by then. On a slow machine the third one starts after the network is back.

Change only that test file: in `faultsFirst`, let the first run of each module wait until every module of `REPOS` has started its first run (a promise that resolves when the last one arrives), then throw. No timer. Later runs do not wait.
A test that starts fewer modules at once must still end: look at every use of `faultsFirst` in the file and give the helper the number to wait for if a use needs another one. Change no product code and weaken no expectation.
Look in the same file for other pauses that decide the outcome and do the same for them where it is simple.

Run the file five times, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
