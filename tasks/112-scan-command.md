# 112: `sunset scan` shows what a night would do with a repository

Read `AGENTS.md`. Do not commit. Change only the files this task needs.

## Why

A team that wants to know whether Sunset Shift fits their repository has to fill in keys, a roster and
budget caps first. The Scout already reads a checked-out repository without keys, without a model and
without running its build. Give it a command of its own.

## What to build

`pnpm sunset scan <repository> [--json]`

`<repository>` is one of:

- a path to a local folder (it starts with `.`, `/` or `~`, or it exists as a folder). It is read in place and never written.
- `owner/name` or `https://github.com/owner/name` (optional `.git`, optional trailing slash): a public GitHub
  repository. It is cloned with `git clone --depth 1 --no-tags --single-branch` from
  `https://github.com/<owner>/<name>.git` into a new folder below `<SUNSET_HOME>/scan/`, and that folder is
  removed at the end, also after an error. Check owner and name against a strict pattern
  (`[A-Za-z0-9_.-]+`, not starting with `-` or `.`), pass arguments as an array, run git with
  `GIT_TERMINAL_PROMPT=0`, no credential helper, hooks off, no submodules, no LFS smudge, and a time limit of
  5 minutes. Look for an existing git runner in `packages/tools` or `packages/challenger` and use it when it fits.

The command:

- needs no key, no `.env`, no `config/` file, no budget, no lease, no Omega store and no model; it must be handled
  before any of those is loaded. It runs nothing from the scanned repository (no Maven, no wrapper, no hooks).
- calls the existing `scout()` with no `sonar` target. Do not write a second POM reader. Read
  `packages/challenger/src/reactor.ts` first.
- prints plain text, or with `--json` one JSON document with the same facts. The exit code is 0 when the scan
  finished, 1 when the repository could not be read or cloned, 2 for wrong usage.

Put it in its own file, `packages/crew/src/scan-command.ts`, beside `report-command.ts`, with a pure function that
turns a `ScoutReport` and the findings into a `ScanResult`, and one that renders the text. `cli.ts` only parses and
calls it. `scan` takes exactly one positional and `--json`; every other option with it is a usage error, and `--json`
with another command is one too. The other commands still refuse positionals.

## What it reports

1. Build system, the Java level and the file it is set in, number of modules, main files, test files, test methods.
2. The modules in the order a night would take them, each with its Java level, how many test methods it has, the
   modules it waits for, and one of these words:
   - `migrate`: the Java level is below 17, or is not stated. When it is not stated say so.
   - `already there`: the level is 17 or more.
   - `no code`: packaging `pom` with no main and no test files.
   Print at most 40 modules, then `… and N more`; `--json` has all of them.
3. "What the crew would do first": for modules marked `migrate`, how many have tests to hold the new code to, and
   how many have none (for those the crew first writes tests, and a person merges that test pull request before the
   module moves on). Check this against `packages/crew/src/agents/characterizer.ts` and `docs/ARCHITECTURE.md` and word
   it so it is true.
4. "Known trouble spots", only when found, each with the file (at most 5 files, then a count):
   - Imports in `src/main` and `src/test` Java files of packages that Java 11 removed from the JDK:
     `javax.xml.bind`, `javax.xml.ws`, `javax.jws`, `javax.activation`, `javax.annotation.` only for the names the
     JDK had (`Generated`, `PostConstruct`, `PreDestroy`, `Resource`, `Resources`), `org.omg`, and `jdk.nashorn`
     (removed in 15). Say what replaces it in one short clause. Take the wording from `recipes/java17/guide.md`
     where it has one.
   - Plugins in a POM that do not run on Java 17: `findbugs-maven-plugin`, `cobertura-maven-plugin`, and
     `jacoco-maven-plugin` with a literal version below 0.8.7. Say nothing about a version that is a property you
     cannot resolve.
   Keep these in one data table, easy to extend. Look only at files below module folders, never follow symbolic
   links, skip files above 1 MB, and skip the folders in `skip-dirs.ts`.
5. POM problems the Scout found, at most 10.
6. When the build is not Maven: one plain sentence that the crew's Java packs need Maven, and nothing about modules.
7. A last line: nothing was built, changed or sent, and where to read how to start a night (`docs/operating.md`).

Everything that comes from the repository (module ids, paths, versions, POM problems) is untrusted text. Before it
is printed as text, replace control characters (including ESC, CR and the C1 range) and cut a name at 200
characters. Look for an existing helper first.

The scan is a promise about what the code reads, not about what will be merged. Do not print a success rate, a price
or a time.

## Tests

Beside the code, no network: a fake cloner is injected for GitHub names (test the exact argument list and
environment of the real one, and that its folder is removed after success and after a failure). Cover: a local
multi-module fixture with a mix of the three words and dependency order; a repository without tests; a Gradle
folder; each trouble spot; a JaCoCo version given as a property; a name with an escape sequence; `--json`; usage errors;
that no key and no config file is needed (an empty environment apart from `PATH` and `SUNSET_HOME`); that a local
folder is unchanged afterwards. New code has at least 80% line coverage.

## Docs

`README.md`: a short section "See what it would do with your repository" right after "Try it in two minutes", with
the command and one sentence. `AGENTS.md`: one line in the command list. `docs/operating.md`: a first step in "Before
the first night". Plain words, no praise.

## Checks

`pnpm typecheck`, `pnpm exec biome check packages scripts`, and the tests of the files you changed. In the final
text say what you built, what you left out and why.
