# Task 035: give the night's Scout and Characterizer their SonarQube sources

Repository clone: the current working directory, based on main. Do not push.

## Why

On every night so far the Scout logged `sonar_mcp_unreachable` with "no MCP server is configured", and
the Characterizer logged `sonar_unavailable` with "no SonarQube source is configured". The night
wiring never gives them a source:

- `realReports` in `packages/crew/src/wiring.ts` calls `impl.scout(repo, { epoch, emit, api })`
  without `mcp`, so the Scout falls back to the Web API, which has no coverage. The Dispatcher's
  readiness score (`meanCoverage` in `packages/crew/src/agents/dispatcher.ts`) then reads 0% coverage
  for every repository.
- The `characterize` dependency in `wiring.ts` passes no `openIssues`, so every manifest records the
  module's SonarQube issues as unavailable.

The SonarQube MCP server is the Docker image `mcp/sonarqube`; `dockerTransport(env)` in
`packages/tools/src/sonar/mcp.ts` starts it, and the pre-flight check (`checkSonarqube` in
`packages/core/src/preflight.ts`) already proves it answers with `SONAR_TOKEN` and `SONAR_ORG`.

## 1. The Scout gets the MCP server

In `realReports`, pass `mcp` in the Scout context: a factory that calls `dockerTransport` with
`SONARQUBE_TOKEN` set from `SONAR_TOKEN` and `SONARQUBE_ORG` from `SONAR_ORG` (the values `readEnv`
already gives as `sonarToken` and `sonarOrg`), plus `PATH`, `HOME` and `DOCKER_HOST` from the
environment when present. Never put a value on a command line, in an event or in an error. Keep the
Web API source as it is, so a machine without Docker or the image still gets the gate and issues
through the fallback the Scout already has. Let tests and `options.impl` replace the factory, and
make no network call or Docker call in a test.

## 2. The Characterizer gets the module's open issues

In the `characterize` dependency in `wiring.ts`, pass `openIssues`: the open issues of the
repository's SonarQube project (`sonarProjectKey(crewEnv.sonarOrg, repo.name)`) from the existing
`SonarApi` (`packages/tools/src/sonar/api.ts`), kept to the files of this module: files under the
module's directory, and not under the directory of another module of the same reactor nested inside
it. A failure returns an `unavailable` part with a short reason (never the token), so capture goes on
as it does now. Read `SonarIssue` and `Target` in `api.ts` for the file field and do not invent one;
if the Web API gives no file path you can match, record that in `docs/deviations.md` and pass the
project's issues unfiltered with a reason saying so.

## 3. Stored manifests

Manifests are hashed and stored in the manifest memory, and a mismatch stops a module with
`manifest_tampered`. Check whether `sonarIssues` is part of the hash. If it is, a manifest stored
before this change (recorded as `unavailable`) must still load and verify unchanged: prove it with a
test that stores a manifest with `sonarIssues: { status: "unavailable", ... }`, then characterizes the
same module with an `openIssues` that returns issues, and gets no `manifest_tampered`. Do not change
how a stored manifest is verified to make this pass; if it cannot pass without that, stop and say why
in your final message.

## 4. Docs

`docs/operating.md`: the night reads SonarQube through the MCP server in Docker (`docker pull
mcp/sonarqube` once) and falls back to the Web API without it.

## Tests

Beside the existing wiring tests (`packages/crew/src/wiring.test.ts` or a new
`wiring.sonar.test.ts`): the Scout context gets an `mcp` factory and the factory's child environment
has the three variable names with no value in any event; the Characterizer's `openIssues` keeps a
module's own files and drops files of a nested module; an API failure gives `unavailable` without the
token in the reason.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Give the night's Scout and Characterizer their SonarQube sources"`
