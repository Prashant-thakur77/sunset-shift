# Refuse a patch that leaves a container image on the old Java

## Why

- sunset-shift-fleet/ratel: the patch names `eclipse-temurin:17-slim`. Docker Hub has no such tag (the official image has no Debian variants). The build stage above it stays on `maven:3-jdk-8`, which cannot compile for Java 17.
- fleetman-webapp was merged with `Dockerfile` still on `tomcat:8.5.16-jre8`, and para with `maven:3.8-jdk-11-slim` and `adoptopenjdk/openjdk11:ubi-minimal-jre`. The code needs Java 17, so their images do not build or start any more.

The recipe guide says all this in words. Nothing checks it.

## What to do

1. New file `packages/challenger/src/container-image.ts`, pure functions plus one reader:
   - `javaOfImage(image: string): number | undefined`: the Java version an image reference pins. Strip a `--platform=…` option, a `@sha256:…` digest and ` AS name`. In this order, first match wins:
     1. in the tag: `jdk`, `jre`, `java`, `openjdk`, `temurin`, `corretto`, `zulu`, `liberica` followed by an optional `-` and one or two digits that no digit follows (`maven:3-jdk-8`, `tomcat:9.0-jdk17-openjdk-slim`, `maven:3.9-eclipse-temurin-8`, `tomcat:8.5.16-jre8`);
     2. in the last part of the image name: `openjdk11`, `java17-debian12`, `oraclejdk8`, the same words directly followed by digits;
     3. for images that are a JDK or JRE by name (last name part `openjdk`, `java`, `eclipse-temurin`, `amazoncorretto`, `adoptopenjdk`, `ibmjava`, `sapmachine`, `ibm-semeru-runtimes`, or beginning with `zulu-openjdk` or `liberica-openj`): the leading number of the tag, with `1.8` read as 8.
     Anything else is `undefined`: an unknown image is never refused.
   - `unpublishedTag(image: string): boolean`: true for the official image `eclipse-temurin` (also `docker.io/library/eclipse-temurin` and `library/eclipse-temurin`) with a tag that has `slim`, `stretch`, `buster`, `bullseye`, `bookworm` or `trixie` as one of its `-` parts.
   - `readStages(text: string)`: the `FROM` lines with their 1-based line number and image. Case-insensitive, comments and CRLF handled, `ARG NAME=value` lines before the first `FROM` filled in for `$NAME` and `${NAME}`; a name that is not known leaves the image out. `FROM` a stage name defined above it is left out, and `scratch` too.
   - `findImageFaults(files: readonly {path: string; text: string}[], targetJava: number)`: a fault per stage with a lower Java than `targetJava` and per unpublished tag. Evidence, one line each:
     `docker/server/Dockerfile:1 starts from maven:3-jdk-8, which has Java 8. Code for Java 17 does not build or run there. An image that exists: maven:3-eclipse-temurin-17`
     `docker/server/Dockerfile:6 names eclipse-temurin:17-slim. Docker Hub has no such tag. An image that exists: eclipse-temurin:17-jre`
     The suggestion: `maven` → `maven:3-eclipse-temurin-<N>`, `gradle` → `gradle:8-jdk<N>`, `tomcat` → `tomcat:<first two parts of the version in the tag, else 9.0>-jdk<N>`, everything else → `eclipse-temurin:<N>-jre`, or `-jdk` when the image or tag says `jdk`.
   - the reader: files named `Dockerfile`, `Dockerfile.*`, `*.Dockerfile` or `Containerfile` (case-insensitive) that belong to the module: below the module's folder, but not below the folder of another module of the reactor nested in it. Not below `src/test`, `target`, `node_modules` or `.git`; no symlinks; files of at most 256 KiB, at most 200 folders deep walk (reuse the walking helper that other checks use, look in `packages/challenger/src/inventory.ts` and `module-dir.ts`).
2. Run it in `packages/challenger/src/challenge.ts` beside `run_goal_without_opens` (see line 357 and what is around it), only when the pack raises the Java version. It costs nothing, so run it with the other cheap checks. Target Java is the pack's class major minus 44. New refusal reason `container_image_wrong`, one refusal per module with one line per fault (at most 10), `file` set to the first file.
   A fault that the base commit already had with an image older than the module's Java **before** the change (it was broken before) is not refused: compare with the Java of the module's old class version when it is known.
3. Wire the reason in as `run_goal_without_opens` is: `packages/core/src/types.ts`, `packages/report/src/facts-needs.ts` (plain words for a person), `STANDING_REASONS` in `packages/crew/src/pipeline.ts`.
4. `packages/crew/src/plain-log.ts` or `packages/core/src/plain-log.ts` only if you add an event kind. Prefer adding none.

## Tests

`packages/challenger/src/container-image.test.ts`: every image named above and these: `openjdk:8-slim`, `java:8`, `eclipse-temurin:17-jre`, `eclipse-temurin:17-jdk-alpine`, `amazoncorretto:8`, `azul/zulu-openjdk-alpine:8u292`, `gcr.io/distroless/java17-debian12`, `node:18`, `postgres:16`, `maven:3.9.6`, `ubuntu:22.04`; ARG with and without a default; `FROM build`; CRLF; a Dockerfile under `src/test`; one that belongs to a nested module; one that was broken before the change. In the test file for `challenge.ts`: a patch with the ratel files is refused with both lines, and one with good images passes.

## Rules

No command may take more than 90 seconds; run only the new test file, the challenge test file you touch and `packages/report/src/facts-needs.test.ts`, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. Strict TypeScript, no `any`. No attribution lines. Do not commit. Do not edit the recipe guide. Change nothing else.
