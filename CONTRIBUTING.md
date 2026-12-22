# Contributing

Three things help most, and only the last one needs you to know the code.

## Tell us about a repository it got wrong

Open an issue with the repository, the module and what the crew said about it: the reason from the
morning report, or the output of `pnpm sunset scan owner/name`. A patch that was refused although it
was right is as useful as one that got through although it was wrong. If you know the fix that worked
by hand, add it.

## Add what you know to a guide

Each migration has a guide in plain Markdown, for example
[`recipes/java17/guide.md`](recipes/java17/guide.md). Every task the crew hands to Tirion includes
it. If you have learned that a plugin or library breaks on Java 17, one line saves the next team an
attempt: the version that fails, the lowest version that works, and how you saw it. Please give only
versions you have built with. The lowest one matters, because the guide asks for the smallest change.

## Add a migration

A migration is a folder of data in `recipes/`. For one that runs on Maven, the crew's own code
changes by one line (step 1 below), and it needs a fixture and a test (step 2):

```text
recipes/<name>/
  pack.yml     what it applies to, the recipe to run and the checks afterwards
  guide.md     what Tirion is told about the changes the recipe leaves
  gitar/       review rules for these pull requests (optional)
  README.md    versions, licences and how it was tested
```

```yaml
name: java21                        # the folder's name
applies: { build: maven, javaBelow: 21, javaAtLeast: 17 }
requires: [java17]                  # packs that must have merged for the module first (optional)
codemod:
  - id: upgrade-to-java21
    jdk: 17                         # 8, 17 or 21: the JDK this step runs on
    command: [mvn, "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run", "..."]
guide: guide.md
checks:
  classMajor: 65                    # what the compiled classes must be
  forbiddenImports: []              # packages or classes that must be gone afterwards
gitar: gitar/
```

The loader accepts only these keys and names the line of every mistake
([`pack.ts`](packages/crew/src/recipes/pack.ts)). A command is a list of arguments and its program
must be `mvn`. Pin every version. Then:

1. Add the name to `PACK_NAMES` in [`config.ts`](packages/core/src/config.ts), so a roster may use it.
2. Add a small fixture project to `packages/crew/fixtures/` that needs the migration, and a test
   beside [`packs.java.test.ts`](packages/crew/src/agents/packs.java.test.ts) that runs the recipe on it.
3. Run it on one repository with a low cap before a whole night.

Every check the crew makes applies to a new pack from the start. A pack cannot switch one off.

Another build tool or language is a bigger step. The Scout, the build runner and the tests that
freeze the old behaviour all read Maven and Java today, so please open an issue first.

## Change the code

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm test:java     # needs JDK 8, 17 and 21; run scripts/prime-maven.sh once before it
```

Open a pull request. It goes through CI, the SonarQube gate (at least 80% coverage on new code) and a
Gitar review, the same as every change so far. [`AGENTS.md`](AGENTS.md) has the rules the code keeps
to. Two of them matter most: a write that leaves the machine goes through `effect()`, and a target
repository's frozen tests are never edited.
