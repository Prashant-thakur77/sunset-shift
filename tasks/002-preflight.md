# 002 Pre-flight

Read `docs/plans/build.md` first. The night must stop here, before spending a token, if anything it needs is missing.

## Build

`scripts/preflight.sh` starts `packages/core/src/preflight.ts`, which runs every check and then reports them all, so the owner fixes everything in one pass.

| Check | Passes when |
| --- | --- |
| toolchain | Node 22.18+, git, gh, jq, Docker daemon answering, Maven, a JDK 8 and a JDK 17 found through SDKMAN or `JAVA8_HOME` and `JAVA17_HOME` |
| disk | At least 20 GB free under `SUNSET_HOME`; `TMPDIR` is not on a tmpfs |
| tirion | `tirion vortex status` exits 0 |
| sonarqube | The MCP server answers `list_organizations` and the result includes `SONAR_ORG` |
| gitar | The Gitar app is installed on every repository in the roster. Find out which API a user token can use for this; if none can, check for a Gitar check run or review on a recent pull request and report "not confirmed" when there is none |
| journal | The journal directory is writable and opens |
| budget | Both caps are set and tonight's remaining budget is above the minimum |

Flags: `--json`, and `--skip <check>` which prints a warning and is refused when `CI_NIGHT=1`.

## Accepted when

- Exit 0 only if every check passes. Otherwise exit 1, with one line for each failure saying what is missing and the command or page that fixes it.
- Each check is a function with injected command and HTTP runners, tested for pass, fail and timeout.
- A test proves no output contains a secret's value.
