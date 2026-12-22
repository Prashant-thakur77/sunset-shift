# Task 070: Draw a benchmark sample the fleet has never seen

Every repository of `eval/samples/heldout-1.json` that could be scored is also in the nightly fleet
(`config/roster.yml`), so faults found on nights over those repositories have shaped the crew. A sample for the
crew's own arm must come from the rest of the dataset.

In `eval/sample.py` add two options, keeping today's output for the present options byte for byte:

- `--exclude-roster <roster.yml>`: before drawing, leave out every dataset repository whose name (the part after
  the owner, compared case-insensitively) is the name of a repository in that roster. The forks in the fleet keep
  the name of their upstream. Read the names with a small line-based reader for `repo: owner/name` entries (look
  at the real file) and fail with a clear error when it finds none; add no dependency.
- `--size N`: the size of the held-out sample (default 30, at least 1).

With `--exclude-roster` the files are named `fresh-<seed>.json` and no development sample is written. The document
also records `excluded_in_fleet` (a count) and `size`. The draw stays a pure function of the seed, the pool and
the size.

Make sure `eval/run_all.py --sample-file eval/samples/fresh-3.json` works with this file, and that its default run
id does not collide with one of the held-out run.

Tests in `eval/tests` beside the present ones: the exclusion (with a different case), the empty roster error, the
size, the unchanged default output. Run the Python tests the way CI does (see `.github/workflows/ci.yml`), then
`python3 eval/sample.py --help`. Do not draw the real sample: the dataset is not in this clone.
