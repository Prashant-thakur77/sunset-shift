# 097c: the online retry of the new build gets no credentials

Gitar on pull request 108: the new code's packaging build now runs online once when an artifact is missing. The
pom of that build is the patch's own, so it can declare a repository, and Maven sends the credentials of a
`<server>` in `settings.xml` to any repository with the same id. The file sandbox hides `~/.m2/settings.xml`, but
a machine without the sandbox does not.

1. `packages/challenger/src/maven.ts`: a new option (for example `noCredentials: true`) runs Maven with `-s` and
   `-gs` on an empty settings file (`<settings/>` with its namespace) that the crew writes once below
   `SUNSET_HOME`, through a temporary file and a rename. Inside the sandbox the file must be readable; look at how
   the read-only and writable folders are listed there.
2. `runPackage` sets it whenever `online` is true, for the base build and for the retry of the head build.
3. Tests with a fake Maven: online packaging passes both flags with the empty file, offline packaging does not, the
   file holds no server and is written again when it was changed, and it is readable in the sandbox's arguments.

Rules: strict TypeScript, no `any`. No network in tests. No command substitution. Do not touch `docs/`, `config/`,
`.env.example`, `.tirion/` or `.gitar/`. Run the tests of `packages/challenger` that do not need Java, then
`pnpm typecheck` and `pnpm lint`. Do not commit.
