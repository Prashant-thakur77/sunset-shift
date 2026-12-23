# Task 142: the build sandbox shows the recipe file of the pack

## Seen (real JDK tests, `packages/crew/src/agents/codemod.java.test.ts`, 4 of 4 fail)
`Recipe(s) not found: sunsetshift.Java17`. The pack's step names `{packDir}/rewrite.yml`. `runMaven` runs in the file
sandbox of `packages/challenger/src/sandbox.ts`, which hides the user's home folder and `SUNSET_HOME`. The pack folder lies in the
repository, below the home folder, so the plugin sees no file and every migration would park at its first step.
The same command outside the sandbox works.

## Wanted
- `MavenOptions` (`packages/challenger/src/maven.ts`) gets `readable?: readonly string[]`: further files or folders mounted read-only.
  `runMaven` passes them to `planSandbox` together with the empty settings file (which has the parameter `readable` already).
- The Codemod (`packages/crew/src/agents/codemod.ts`) passes the pack folder, and nothing else, when a step of the pack uses
  `{packDir}`. A step without the placeholder passes nothing. The pack folder only: never the repository root, which holds `.env`.
- The pack folder that contains a hidden folder, or does not exist, is refused as `planSandbox` does today. Do not loosen anything else.
- Update the head comment of `sandbox.ts` ("Readable again below a hidden folder").

## Tests
- `maven` or `sandbox` test: a `readable` folder below a hidden one gets a `--ro-bind`, never `--bind`; without it there is none.
- `codemod.test.ts`: with a fake runner, the java17 pack's step gets `readable: [<pack folder>]`; a pack without the placeholder gets none.
- Then run the real one, which needs the network of nobody: 
  `JAVA8_HOME=/home/prashant/.sdkman/candidates/java/8.0.514.0+1-tem JAVA17_HOME=/home/prashant/.sdkman/candidates/java/17.0.21.1+2-tem timeout 80 pnpm exec vitest run --config vitest.java.config.ts packages/crew/src/agents/codemod.java.test.ts -t "008 fixture"`
  If your own sandbox does not let it run, say so and stop there: I run it.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
