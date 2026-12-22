# Task 081: faults that stop a merge, and two modules at once

Read `AGENTS.md` first. Each part below was seen today in a rehearsal (`runs/2026-12-26` of another clone). Keep the change small. Do not commit. Do not edit docs.

## 1. The merge step cannot find `gh`

`packages/crew/src/wiring.ts` runs `options.gh ?? systemProgram("gh")`. `systemProgram` looks only in `/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin` and `/bin`. On this machine `gh` is in the user's `~/.local/bin`, so an approved merge ended with `merge saga step reconcile failed: systemProgram: "gh" is not installed in ...` and the module was parked.

- Add an optional setting `SUNSET_GH`, read with the crew's other settings in `packages/core/src/env.ts`: the absolute path of the GitHub CLI. Validate it: absolute, a regular file after symlinks are resolved, executable, not writable by group or others, owned by the current user or root. An invalid value is an error that names the variable and never prints its value. When it is not set, `systemProgram("gh")` is used as now. Never search `PATH`.
- A night (`night` and `resume`) resolves `gh` before it takes any work. If it cannot, the command ends with a clear message that says to install `gh` in one of the system folders or set `SUNSET_GH`, and starts no module. Emit no secret. Tests that inject `options.gh` or fakes must not need a real `gh`.
- Add the variable to `.env.example` with one line of explanation.

## 2. Two modules at once collide in Omega's supervisor

With `parallelModules: 2`, `runOnce` in `packages/tools/src/tirion/worker.ts` makes a new `SubagentSupervisor` with the fixed `supervisorId` `sunset-tirion-worker` for each run. While another module's Tirion run is active in the process, the constructor throws `Subagent supervisorId is already active in this process: sunset-tirion-worker`, every retry fails the same way, and the night stopped itself. Read `SubagentSupervisor` in the installed `@future-agi/omega-core` (`dist/subagents.js` and `.d.ts`).

- Runs of one process that use the same session file share one supervisor and one `FileSubagentSessionStore`. It is made by the first run and disposed when the last active run has ended (count the users; release in `finally`). Keep the fixed id: `sweepStaleSessions` needs it to recognise sessions of a crew process that is gone.
- Sweep stale sessions once, when the shared supervisor is made, before any run starts on it. A sweep must never touch a session that is active in this process.
- If making the supervisor or sweeping fails, the next run tries again; a failed one is not kept.
- Different run directories in one process at the same time (tests do this) must work too. Omega refuses two supervisors with the same id in one process, so pick the id per run directory in a way that is the same after a restart, for example the fixed id plus a short hash of the resolved session file path. A record written before this change has the plain id `sunset-tirion-worker`: make sure such a stale record is still swept after an upgrade in the middle of a night, or explain in a comment why it cannot matter.
- Tests: two runs at once on one run directory both finish and both sessions are in the file with their own results; a stale session of a dead process is swept once; a run that fails still releases its use; two run directories at once work.

## 3. An approved module from an earlier night has no manifest in this night's folder

A module parked for approval on 21 December was approved, and the next night went straight to the Gatekeeper. The Gatekeeper's Challenger step failed with `ENOENT ... runs/<this epoch>/manifests/<slug>.json`, because the manifest is in the earlier night's folder. See `gatekeeperChallenge` in `packages/crew/src/wiring-gates.ts`, and how the Characterizer finds an earlier manifest again (`createManifestMemory`, the manifest memory and its hash).

- Before the Gatekeeper's check, when this night's folder has no manifest for the module, find the manifest the memory names for the module and base commit, check its hash as the Characterizer does, and put a copy in this night's folder (write to a temporary name, then rename). Emit an event that says from which epoch it came, with a plain-log line.
- When none can be found or the hash differs, do not crash: the module goes back to the start of the pipeline (characterize again) instead of being parked with an error. If that is not possible from this point without a large change, park it with a reason that says the recorded behaviour is missing.
- The pack's "before" snapshot for `test-migration` and any other per-module file the Gatekeeper path reads from the same folder need the same care. List in your final text which files you checked.

## 4. A person merged the pull request before the crew did

A person can press Merge on GitHub while the crew waits for an approval. The crew then saw the approval, pushed the patch to the branch again and went on to the merge.

- Before an approved module pushes anything, read the pull request. If it is already merged at the head the crew asked about, do not push and do not open another pull request: record the module as merged, with an event `merged_by_person` that has the pull request number, the merge commit and the head, and a plain-log line. The report must count it as merged and say a person merged it.
- If it was merged at another head, park the module with a reason that says so. If it was closed without a merge, treat it as a refusal by a person.
- While a night waits for an approval, a pull request that is already merged ends the wait the same way: the module does not wait for a separate approval in the crew's own store. Use the existing 30-second look and do not add more than one GitHub read per waiting module per look.
- Read how the merge saga reconciles an existing merge before you write this, and reuse it where it already does the right thing.

## Checks

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run --maxWorkers=4` on the packages you touched. New code has at least 80% line coverage. In the final text, list every decision you made that this file does not settle, and anything you could not do.
