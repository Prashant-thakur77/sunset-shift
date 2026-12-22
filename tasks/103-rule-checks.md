# 103: the project's own rule checks are run before the pull request, and Tirion hears each violation

In a day shift on 22 December `liquibase-linter` used three attempts on its own PMD rules. The project binds
`maven-pmd-plugin:check` to the `verify` phase. The Challenger packages with `package -DskipTests`, so nothing of ours
runs that check, and it failed only in the scan job of the pull request. The evidence for Tirion was then
`PMD 7.17.0 has found 10 violations` and seven lines of Maven's help text. The violations themselves are in the log
as warnings: `[WARNING] PMD Failure: com.acme.Config:26 Rule:ClassWithOnlyPrivateConstructorsShouldBeFinal Priority:1
This class has only private constructors and may be final.`

1. `scanLogFindings` in `packages/tools/src/github/gates/sonar.ts`:
   - Lines that name a violation come first: `PMD Failure:`, `CPD Failure:`, Checkstyle's `[WARN]`/`[WARNING]`/`[ERROR]`
     lines with a `.java:` position and a rule in brackets, SpotBugs' lines with a class and a position, the enforcer's
     `Rule N: … failed with message`. Compiler errors with a position count as before.
   - Maven's help text is no finding: `To see the full stack trace`, `Re-run Maven using the -X switch`, `For more
     information about the errors`, `[Help 1]` alone or with only its address, an empty `[ERROR]`, `##[error]Process
     completed with exit code`.
   - GitHub's timestamp at the start of a line is removed.
   - The limits on count and length stay, but there may be up to 20 violations; one line says how many were left out.
   - A log with only a summary line keeps that line.
2. The packaging check (`packages/challenger/src/packaging.ts`, `PACKAGE_ARGS`) builds with `verify -DskipTests`
   instead of `package -DskipTests`, so checks bound to `verify` run too. `-DskipTests` also skips the integration
   tests. The old build decides, as it does today: when the old code passes `verify -DskipTests` on the old JDK, the new
   code must too. When the old code fails at `verify` but packages, the check falls back to `package` for both builds and
   says so in its detail. The stored baseline names the goal it was measured with; a stored baseline without one was
   measured with `package` and is measured again. The retry online when a plugin is missing works for the new goal too.
   Nothing may be installed or deployed.
3. The evidence of that check uses the same rule for violations as point 1; keep one shared function in a package both
   can use, and do not copy it. Paths are relative to the module.
4. Tests beside the code: a log with ten PMD failures gives ten findings with class, line and rule and no help text; a
   Checkstyle and a SpotBugs log; a log with only the summary; the timestamp is gone; a project whose old build passes
   `verify` and whose new build has a violation is refused with that violation; the fallback to `package`; an old
   baseline without a goal is measured again. Use small log excerpts in the tests, no network.

Rules: strict TypeScript, no `any`, at least 80% coverage on new lines. Do not edit `.env.example`, docs or `.gitar/`.
Do not use command substitution in the shell. Run `pnpm typecheck`, `pnpm lint` and the tests of challenger, tools and
crew once (never watch mode). Do not commit.
