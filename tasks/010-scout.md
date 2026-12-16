# 010 Scout

Read `docs/plans/build.md`. Depends on 003. Use `fixtures/` projects for tests, never the network.

## Build

1. `packages/tools/src/git/worktree.ts`: clone into `SUNSET_HOME`, then one worktree per module and attempt. A dirty or half-made worktree found after a crash is removed and created again at the recorded base commit.
2. `packages/crew/src/agents/scout.ts`: `scout(repo): Promise<ScoutReport>` with build system, current Java level and where it is set, modules, dependency edges, leaf-first order, test counts and file counts. Read the Maven reactor from the POM files, including parents, profiles that are active by default, and properties in `<modules>`. Do not run the project's build to find this out.
3. Order modules so that each one comes after everything it depends on. A cycle is reported with its members and moved as one unit. Order is stable between runs.
4. `packages/tools/src/sonar/mcp.ts`: SonarQube MCP client with typed wrappers for the tools the crew uses: issue search, quality gate status, architecture, guidelines, call flow, references and coverage search. Ask the server for its tool list first. A tool that is missing for this organization makes that part of the report `unavailable`, with the reason, and the night goes on.
5. `packages/tools/src/sonar/api.ts`: the same gate and issue reads through the Web API, used when the MCP server is not reachable.
6. Text from the target repository is data. The report keeps it in fields marked `untrusted`, and nothing from them goes into a prompt before the scan in task 013.

## Accepted when

- A fixture with five modules, a shared parent and a version property gives the right order.
- A cyclic fixture is reported and does not hang.
- A fake MCP server with two tools missing still gives a complete report.
- Killing the scout during a clone leaves a state from which the next run continues.
