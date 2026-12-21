import { describe, expect, it } from "vitest";
import { fileNameOf, hidePaths, hidePathsInWord, isLocalPath } from "./local-path.js";

describe("local paths", () => {
  it("names the file a path word points to, with its place", () => {
    expect(fileNameOf("/home/u/src/A.java:[4,26]")).toBe("A.java:[4,26]");
    expect(fileNameOf("/home/u/src/A.java:12")).toBe("A.java:12");
    expect(fileNameOf("/home/u/src/A.java:12:")).toBe("A.java:12:");
    expect(fileNameOf("/home/u/src/A.java:")).toBe("A.java:");
    expect(fileNameOf("'/home/u/src/A.java'")).toBe("A.java'");
    expect(fileNameOf("C:\\Users\\u\\A.java:[1,2]")).toBe("A.java:[1,2]");
    expect(fileNameOf("~/x/pom.xml")).toBe("pom.xml");
  });

  it("keeps only the name when what follows is not a place", () => {
    expect(fileNameOf("/home/u/src/A.java:[4]")).toBe("A.java");
    expect(fileNameOf("/home/u/src/A.java:[a,b]")).toBe("A.java");
    expect(fileNameOf("/home/u/src/A.java:x")).toBe("A.java");
  });

  it("names no file for a folder, a hidden name or a word that is no path", () => {
    expect(fileNameOf("/home/u/.cache/clones/x")).toBeUndefined();
    expect(fileNameOf("/home/u/.bashrc")).toBeUndefined();
    expect(fileNameOf("/home/u/a.")).toBeUndefined();
    expect(fileNameOf("A.java")).toBeUndefined();
  });

  it("hides whole and inner paths and keeps the spacing", () => {
    expect(isLocalPath("//host/x")).toBe(false);
    expect(hidePathsInWord("--file=/tmp/a.log")).toBe("--file=<local path>");
    expect(hidePaths("see  /home/u/a and https://h/a")).toBe("see  <local path> and https://h/a");
  });
});
