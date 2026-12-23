import { describe, expect, it } from "vitest";
import { versionMoves } from "./version-moves.js";

const file = (path: string, body: string): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${body}`;

const parent = `@@ -1,8 +1,8 @@
 <parent>
   <groupId>org.springframework.boot</groupId>
   <artifactId>spring-boot-starter-parent</artifactId>
-  <version>2.2.6.RELEASE</version>
+  <version>2.5.5</version>
 </parent>
`;

describe("versionMoves", () => {
  it("finds the parent version with its artifact from a context line", () => {
    expect(versionMoves(file("pom.xml", parent))).toEqual([
      { name: "spring-boot-starter-parent", from: "2.2.6.RELEASE", to: "2.5.5" },
    ]);
  });

  it("finds a property and strips .version and -version", () => {
    const body = `@@ -1,3 +1,3 @@
-    <spring-framework.version>5.2.5</spring-framework.version>
+    <spring-framework.version>5.3.10</spring-framework.version>
-    <jackson-version>2.1</jackson-version>
+    <jackson-version>2.2</jackson-version>
`;
    expect(versionMoves(file("app/pom.xml", body))).toEqual([
      { name: "spring-framework", from: "5.2.5", to: "5.3.10" },
      { name: "jackson", from: "2.1", to: "2.2" },
    ]);
  });

  it("finds a plugin version, taking the artifact from the added lines of the run", () => {
    const body = `@@ -1,3 +1,4 @@
-      <artifactId>old</artifactId>
-      <version>0.8.3</version>
+      <artifactId>jacoco-maven-plugin</artifactId>
+      <version>0.8.16</version>
`;
    expect(versionMoves(file("pom.xml", body))).toEqual([
      { name: "jacoco-maven-plugin", from: "0.8.3", to: "0.8.16" },
    ]);
  });

  it("counts the same move in two poms once", () => {
    const patch = `${file("a/pom.xml", parent)}${file("b/pom.xml", parent)}`;
    expect(versionMoves(patch)).toHaveLength(1);
  });

  it("ignores a source line", () => {
    const body = "@@ -1 +1 @@\n-<source>1.8</source>\n+<source>17</source>\n";
    expect(versionMoves(file("pom.xml", body))).toEqual([]);
  });

  it("leaves out placeholders, java.version, compiler properties and long values", () => {
    const body = `@@ -1,6 +1,6 @@
-<x.version>\${a}</x.version>
+<x.version>\${b}</x.version>
-<java.version>8</java.version>
+<java.version>17</java.version>
-<maven.compiler.release-version>8</maven.compiler.release-version>
+<maven.compiler.release-version>17</maven.compiler.release-version>
-<y.version>1</y.version>
+<y.version>${"2".repeat(81)}</y.version>
`;
    expect(versionMoves(file("pom.xml", body))).toEqual([]);
  });

  it("leaves out an added dependency, an unnamed version and a removed artifact", () => {
    const added = "@@ -1 +1,4 @@\n+<artifactId>x</artifactId>\n+<version>1</version>\n";
    expect(versionMoves(file("pom.xml", added))).toEqual([]);
    const unnamed = "@@ -1 +1 @@\n-<version>1</version>\n+<version>2</version>\n";
    expect(versionMoves(file("pom.xml", unnamed))).toEqual([]);
    const gone = "@@ -1,2 +1,2 @@\n-<artifactId>x</artifactId>\n <version>1</version>\n";
    expect(versionMoves(file("pom.xml", gone))).toEqual([]);
  });

  it("looks only at pom.xml files", () => {
    expect(versionMoves(file("build.gradle", parent))).toEqual([]);
    expect(versionMoves(file("not-pom.xml", parent))).toEqual([]);
  });

  it("gives nothing for an empty diff and what was found for a cut one", () => {
    expect(versionMoves("")).toEqual([]);
    const cut = `${file("pom.xml", parent)}diff --git a/x/pom.xml b/x/pom.xml\n--- a/x/pom.xm`;
    expect(versionMoves(cut)).toHaveLength(1);
  });
});
