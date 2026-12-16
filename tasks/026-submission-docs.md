# 026 README and the documents for judges

Read `docs/plans/build.md`. Depends on everything before it. Use plain, short sentences. Make no claim without a source in this repository.

## Build

1. `README.md`: one-sentence pitch on the first line; the numbers table; a mermaid diagram; what each of the nine agents does in one line; how to run it, with the kill test as the first command; how Tirion, SonarQube, Gitar, Omega and Future AGI are each used, with a link to the code; tools and models used in building it; what does not work yet. Say that Vortex is wired in but not available for this organization, and that five checks decide a merge, unless `results/` shows Vortex runs.
2. `docs/JUDGES.md`: the kill test in under five minutes, one benchmark repository again, and a table from each judging criterion to the file, command or log line that shows it.
3. `docs/ARCHITECTURE.md`: the path of one module, what happens at a kill in each step, why the effect gateway is built as it is, and known limits.
4. `docs/DEMO.md`: a run of show for a video of at most three minutes, with time, picture, words and the command for each scene. Every scene is a real run, and sped-up parts are labelled.
5. `docs/feedback-notes.md`: what worked, what broke and what is missing in Tirion and Omega, taken from `docs/deviations.md` and the build journal, with steps to repeat each problem.
6. `docs/posts.md`: drafts for X and LinkedIn. They are not posted from here.
7. `scripts/check-consistency.ts`: numbers in these documents are written as `<!-- n:key -->value<!-- /n -->`. The script compares each with the value computed from `results/` and `runs/`, and also fails on a number near the words "repeated", "merged", "passed" or "refused" that has no marker. `--write` updates the values. CI runs it.

## Accepted when

- The consistency script passes, and fails after one value is changed by hand.
- Every command in README and JUDGES is run by a script from a clean clone.
- Every link to a file in the repository works.
