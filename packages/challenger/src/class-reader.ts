/**
 * The check `libraries_read_classes`: a library of the module that works on class files (ByteBuddy,
 * ASM, Javassist) must be able to read the module's new class files, and Guice must be able to
 * create an object on the new JDK (Guice 3.0 fails on Java 17, no test has to inject). A Java agent on an old
 * ByteBuddy installs on Java 17, captures nothing and prints no error, so no test shows it. The
 * library is asked in a process of its own, with the same probe pattern as `framework-reader.ts`,
 * whose compile and run helpers it shares. Deterministic; no model.
 */
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Check, compareCodeUnits, type Refusal, redact } from "@sunset-shift/core";
import type { EventSink } from "./behaviour.js";
import { type ClassVersion, highestClass } from "./class-version.js";
import { readClassRefs } from "./classfile.js";
import {
  compileJava,
  type FrameworkResult,
  jarHas,
  moduleOf,
  openedBy,
  PROBE_LIMIT_MS,
  type ProbeRun,
  runJavaProgram,
} from "./framework-reader.js";

export const LIBRARIES_CHECK = "libraries_read_classes";
const READER_CLASS = "ReaderProbe";

interface Library {
  id: "byte-buddy" | "asm" | "javassist" | "guice" | "feign";
  /** A jar holding one of these entries carries the library (also when shaded). */
  entries: readonly string[];
  /** What a production class of the module refers to when it uses the library. */
  token: string;
  /** The text after the message, for a target up to Java 17; empty names no version. */
  raise: string;
}

export const LIBRARIES: readonly Library[] = [
  {
    id: "byte-buddy",
    entries: [
      "net/bytebuddy/utility/OpenedClassReader.class",
      "net/bytebuddy/jar/asm/ClassReader.class",
    ],
    token: "net/bytebuddy/",
    raise: "Raise it to 1.11.22 or later.",
  },
  {
    id: "asm",
    entries: ["org/objectweb/asm/ClassReader.class"],
    token: "org/objectweb/asm/",
    raise: "Raise it to 9.1 or later.",
  },
  {
    id: "javassist",
    entries: ["javassist/ClassPool.class"],
    token: "javassist/",
    raise: "",
  },
  {
    id: "guice",
    entries: ["com/google/inject/Guice.class"],
    token: "com/google/inject/",
    raise: "Raise it to 5.0.1 or later.",
  },
  {
    id: "feign",
    entries: ["feign/DefaultMethodHandler.class"],
    token: "feign/",
    raise: "Raise it to 11.2 or later, or open java.base/java.lang.invoke in the jar's manifest.",
  },
];

const FEIGN_CLIENT = "org/springframework/cloud/openfeign/FeignClient";
const ACC_PUBLIC = 0x0001;
const ACC_STATIC = 0x0008;

/**
 * Whether a class file is a Feign client interface: an interface with a default method (public, not
 * static, with code) that refers to `feign/` or to `FeignClient`. Pure; false for bytes that are no class.
 */
export function feignClientInterface(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString("latin1");
  if (!text.includes("feign/") && !text.includes(FEIGN_CLIENT)) return false;
  try {
    const refs = readClassRefs(bytes);
    return (
      refs.isInterface &&
      refs.methods.some(
        (m) => m.code && (m.access & ACC_PUBLIC) !== 0 && (m.access & ACC_STATIC) === 0,
      )
    );
  } catch {
    return false;
  }
}

export const READER_SOURCE = `import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.nio.file.Files;
import java.nio.file.Paths;

public class ${READER_CLASS} {
  public static void main(String[] args) throws Exception {
    byte[] bytes = Files.readAllBytes(Paths.get(args[1]));
    System.out.println("result " + ask(args[0], bytes));
  }

  static String one(String text) {
    return text == null ? "" : text.replace('\\n', ' ').replace('\\r', ' ');
  }

  static boolean readFailure(Throwable t) {
    String m = t.getMessage() == null ? "" : t.getMessage();
    return t instanceof IllegalArgumentException || t instanceof ClassFormatError
        || t instanceof IOException || m.contains("class file version") || m.contains("major version")
        || initFailure(t);
  }

  static boolean initFailure(Throwable t) {
    return t instanceof ExceptionInInitializerError || t instanceof NoClassDefFoundError;
  }

  static Throwable root(Throwable t) {
    Throwable r = t;
    while (r.getCause() != null && r.getCause() != r) r = r.getCause();
    return r;
  }

  static String described(Throwable t) {
    if (initFailure(t)) {
      Throwable r = root(t);
      return r.getClass().getSimpleName() + ": " + one(r.getMessage());
    }
    return one(t.getMessage() == null ? t.toString() : t.getMessage());
  }

  public static class Target {
    public Target() { }
  }

  static boolean guiceName(String text) {
    return text.contains("com/google/inject") || text.contains("com.google.inject");
  }

  /** Whether a cause of the chain is one of the failures that Guice on a new JDK shows (by class name: Java 8 too). */
  static boolean guiceFailure(Throwable t) {
    Throwable c = t;
    for (int n = 0; c != null && n < 30; n++) {
      String name = c.getClass().getName();
      String m = c.getMessage() == null ? "" : c.getMessage();
      if (name.equals("java.lang.reflect.InaccessibleObjectException")
          || name.equals("java.lang.ExceptionInInitializerError")
          || name.equals("java.lang.UnsupportedClassVersionError")
          || m.contains("class file version") || m.contains("major version")) return true;
      if (name.equals("java.lang.NoClassDefFoundError") && guiceName(m)) return true;
      c = c.getCause();
    }
    return false;
  }

  static String guiceVerdict(Throwable t) {
    Throwable r = root(t);
    String text = r.getClass().getSimpleName() + ": " + one(r.getMessage());
    return (guiceFailure(t) ? "fail " : "error ") + text;
  }

  /** Reflection only, so that this source compiles without Guice: createInjector() then getInstance(Target). */
  static String guice() {
    try {
      Class<?> guice = Class.forName("com.google.inject.Guice");
      Class<?> module = Class.forName("com.google.inject.Module");
      Class<?> injectorType = Class.forName("com.google.inject.Injector");
      Object none = java.lang.reflect.Array.newInstance(module, 0);
      Object injector = guice.getMethod("createInjector", none.getClass()).invoke(null, none);
      Object made = injectorType.getMethod("getInstance", Class.class).invoke(injector, Target.class);
      return made instanceof Target ? "ok" : "error no object";
    } catch (InvocationTargetException e) {
      return guiceVerdict(e.getCause() == null ? e : e.getCause());
    } catch (ClassNotFoundException | NoSuchMethodException | IllegalAccessException e) {
      return "error " + one(String.valueOf(e));
    } catch (Throwable t) {
      return guiceVerdict(t);
    }
  }

  public interface Client {
    default String hello() { return "hello"; }
  }

  /** Whether a cause of the chain is an InaccessibleObjectException (by class name: Java 8 has none). */
  static Throwable inaccessible(Throwable t) {
    Throwable c = t;
    for (int n = 0; c != null && n < 30; n++) {
      if (c.getClass().getName().equals("java.lang.reflect.InaccessibleObjectException")) return c;
      c = c.getCause();
    }
    return null;
  }

  static String feignVerdict(Throwable t) {
    Throwable found = inaccessible(t);
    if (found != null) return "fail " + one(found.getMessage());
    return "error " + one(String.valueOf(t));
  }

  /** Reflection only: DefaultMethodHandler(Method) with setAccessible(true), as Feign does for a client. */
  static String feign() {
    try {
      Class<?> handler = Class.forName("feign.DefaultMethodHandler");
      java.lang.reflect.Constructor<?> make = handler.getDeclaredConstructor(java.lang.reflect.Method.class);
      make.setAccessible(true);
      make.newInstance(Client.class.getMethod("hello"));
      return "ok";
    } catch (InvocationTargetException e) {
      return feignVerdict(e.getCause() == null ? e : e.getCause());
    } catch (ClassNotFoundException | NoSuchMethodException e) {
      return "error " + one(String.valueOf(e));
    } catch (Throwable t) {
      return feignVerdict(t);
    }
  }

  static String ask(String kind, byte[] bytes) {
    if (kind.equals("guice")) return guice();
    if (kind.equals("feign")) return feign();
    try {
      if (kind.equals("byte-buddy")) {
        Class<?> opened = null;
        try { opened = Class.forName("net.bytebuddy.utility.OpenedClassReader"); } catch (ClassNotFoundException e) { }
        if (opened != null) opened.getMethod("of", byte[].class).invoke(null, (Object) bytes);
        else Class.forName("net.bytebuddy.jar.asm.ClassReader").getConstructor(byte[].class).newInstance((Object) bytes);
      } else if (kind.equals("asm")) {
        Class.forName("org.objectweb.asm.ClassReader").getConstructor(byte[].class).newInstance((Object) bytes);
      } else {
        Object pool = Class.forName("javassist.ClassPool").getConstructor(boolean.class).newInstance(false);
        pool.getClass().getMethod("makeClass", InputStream.class).invoke(pool, new ByteArrayInputStream(bytes));
      }
      return "ok";
    } catch (InvocationTargetException e) {
      Throwable t = e.getCause() == null ? e : e.getCause();
      return (readFailure(t) ? "fail " : "error ") + described(t);
    } catch (ClassNotFoundException | NoSuchMethodException e) {
      return "error " + one(String.valueOf(e));
    } catch (Throwable t) {
      if (initFailure(t)) return "fail " + described(t);
      return "error " + one(String.valueOf(t));
    }
  }
}
`;

export interface ReaderRequest {
  javaHome: string;
  library: Library["id"];
  /** The jar that holds the library; with no `classpath`, nothing else is on the class path but the probe. */
  jar: string;
  /** Guice: all jars of the module's class path, `jar` first. */
  classpath?: readonly string[];
  /** Run with `--add-opens java.base/<opensPackage>=ALL-UNNAMED`, as the module's packaging does. */
  opens?: boolean;
  /** The package `opens` opens; default `java.lang` (Feign: `java.lang.invoke`). */
  opensPackage?: string;
  classFile: string;
}

/** Runs the probe. Injected in tests, which need no JDK. */
export type ReaderRunner = (request: ReaderRequest) => Promise<ProbeRun>;

/** The real runner: the new JDK, no other option, class path `<probe>:<library jar>`. */
export const runReaderProbe: ReaderRunner = async ({
  javaHome,
  library,
  jar,
  classpath,
  opens,
  opensPackage,
  classFile,
}) =>
  runJavaProgram({
    javaHome,
    probeDir: await compileJava(javaHome, READER_CLASS, READER_SOURCE),
    className: READER_CLASS,
    classpath: classpath ?? [jar],
    jvmArgs:
      opens === undefined
        ? []
        : ["--add-opens", `java.base/${opensPackage ?? "java.lang"}=ALL-UNNAMED`],
    args: [library, classFile],
  });

export interface ReaderLine {
  state: "ok" | "fail" | "error";
  message: string;
}

/** The result line of the probe, or undefined when there is none. */
export function parseReader(stdout: string): ReaderLine | undefined {
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("result ")) continue;
    const rest = line.slice("result ".length).trim();
    if (rest === "ok") return { state: "ok", message: "" };
    // A state without a text is trimmed to the bare word: it has an empty message.
    if (rest === "fail") return { state: "fail", message: "" };
    if (rest === "error") return { state: "error", message: "" };
    if (rest.startsWith("fail ")) return { state: "fail", message: rest.slice(5) };
    if (rest.startsWith("error ")) return { state: "error", message: rest.slice(6) };
  }
  return undefined;
}

/** `byte-buddy-1.10.18.jar` gives `1.10.18`: the text after the first `-` followed by a digit. */
export function jarVersion(jar: string): string {
  const name = basename(jar).replace(/\.jar$/, "");
  for (let i = 0; i < name.length - 1; i++) {
    const next = name.charCodeAt(i + 1);
    if (name[i] === "-" && next >= 48 && next <= 57) return name.slice(i + 1);
  }
  return "unknown version";
}

/** The text for the worker who gets the next attempt. */
export function libraryEvidence(args: {
  library: Library;
  version: string;
  major: number;
  module: string;
  message: string;
}): string {
  const java = args.major - 44;
  const where = args.module === "" ? "" : ` (module ${args.module})`;
  // The JVM prints `unnamed module @7137feef`; the hash differs every run, so it is dropped.
  const cleaned = args.message.replace(/(unnamed module) @[0-9a-fA-F]+/g, "$1");
  const message = cleaned === "" ? "without a message" : cleaned;
  const raise =
    args.library.raise === ""
      ? ""
      : java <= 17
        ? ` ${args.library.raise}`
        : ` Raise it to a version that supports Java ${java}.`;
  if (args.library.id === "feign")
    return redact(
      `${args.library.id} ${args.version} cannot make a client whose interface has a default method on Java ${java} (${message}). A program with such a client then does not start, and no test has to show it.${raise}${where}`,
    );
  if (args.library.id === "guice")
    return redact(
      `${args.library.id} ${args.version} cannot create an object on Java ${java} (${message}). A program that injects a class then fails, and no test has to show it.${raise}${where}`,
    );
  return redact(
    `${args.library.id} ${args.version} cannot read Java ${java} class files (${message}). A library or agent that works on class files then does nothing or fails, and no test has to show it.${raise}${where}`,
  );
}

export interface LibrariesInput {
  worktree: string;
  javaHome: string;
  classes: readonly ClassVersion[];
  /** Class path of the root module, from the work copy of the behaviour checks. */
  classpath: readonly string[] | undefined;
  classpathOf?: (moduleDir: string) => Promise<readonly string[]>;
  /** The base commit's lowest class version; the old libraries are assumed to read Java 8 classes. */
  oldMajor: number;
  emit: EventSink;
  runner?: ReaderRunner;
}

/**
 * Runs the check on every module with production classes. The class path of the work copy holds
 * test and provided scopes too, and no scope information is at hand, so a library counts only when
 * a production class of the module refers to it.
 */
export async function checkLibraries(input: LibrariesInput): Promise<FrameworkResult> {
  const { emit } = input;
  const skip = (detail: string): FrameworkResult => {
    emit("check_skipped", { check: LIBRARIES_CHECK, detail });
    return { refusals: [] };
  };
  const groups = new Map<string, ClassVersion[]>();
  for (const c of input.classes) {
    const key = moduleOf(c.file);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const used: { module: string; classes: ClassVersion[]; libraries: Library[] }[] = [];
  for (const module of [...groups.keys()].sort(compareCodeUnits)) {
    const classes = groups.get(module) ?? [];
    const buffers = await Promise.all(
      classes.map((c) =>
        readFile(join(input.worktree, c.file)).then(
          (b) => b,
          () => Buffer.alloc(0),
        ),
      ),
    );
    const texts = buffers.map((b) => b.toString("latin1"));
    const libraries = LIBRARIES.filter((l) =>
      l.id === "feign"
        ? buffers.some((b) => feignClientInterface(b))
        : texts.some((t) => t.includes(l.token)),
    );
    if (libraries.length > 0) used.push({ module, classes, libraries });
  }
  if (used.length === 0)
    return skip(
      "no production class refers to ByteBuddy, ASM, Javassist, Guice or a Feign client (scopes are not known)",
    );
  const probes: {
    where: string;
    module: string;
    library: Library;
    jar: string;
    classpath: readonly string[];
    opens: string | undefined;
    opensPackage: string;
    top: ClassVersion;
  }[] = [];
  const notRun: string[] = [];
  for (const u of used) {
    const where = u.module === "" ? "the module" : `module ${u.module}`;
    let classpath: readonly string[] | undefined;
    if (u.module === "") classpath = input.classpath;
    else if (input.classpathOf !== undefined) {
      try {
        classpath = await input.classpathOf(u.module);
      } catch (error) {
        notRun.push(`${where}: ${redact(error instanceof Error ? error.message : String(error))}`);
        continue;
      }
    }
    if (classpath === undefined) {
      notRun.push(`${where}: no class path was resolved`);
      continue;
    }
    // The groups are built from the class list, so a module always has a class and this case
    // cannot be expressed through the input; the tests of `librariesVerdict` cover the outcome.
    const top = highestClass(u.classes);
    if (top === undefined) {
      notRun.push(`${where}: no class was read, so its libraries were not measured`);
      continue;
    }
    const opens = u.libraries.some((l) => l.id === "guice")
      ? await openedBy(join(input.worktree, u.module))
      : undefined;
    const feignOpens = u.libraries.some((l) => l.id === "feign")
      ? await openedBy(join(input.worktree, u.module), "java.lang.invoke")
      : undefined;
    for (const library of u.libraries) {
      for (const jar of classpath) {
        if (!jar.endsWith(".jar")) continue;
        let holds = false;
        for (const entry of library.entries) holds ||= await jarHas(jar, entry);
        if (!holds) continue;
        // Guice needs javax.inject, aopalliance and Guava: every jar, the Guice jar first.
        const all =
          library.id === "guice" || library.id === "feign"
            ? [jar, ...classpath.filter((j) => j !== jar && j.endsWith(".jar"))]
            : [jar];
        probes.push({
          where,
          module: u.module,
          library,
          jar,
          classpath: all,
          opens: library.id === "guice" ? opens : library.id === "feign" ? feignOpens : undefined,
          opensPackage: library.id === "feign" ? "java.lang.invoke" : "java.lang",
          top,
        });
      }
    }
  }
  if (probes.length === 0 && notRun.length === 0)
    return skip("no jar of the class path holds the libraries the module refers to");
  emit("check_started", { check: LIBRARIES_CHECK });
  const runner = input.runner ?? runReaderProbe;
  const refusals: Refusal[] = [];
  let ok = 0;
  let environment = false;
  const notes: string[] = [];
  for (const p of probes) {
    const what = `${p.where}: ${p.library.id} ${basename(p.jar)}`;
    if (input.oldMajor > 52) {
      notRun.push(`${what}: the base commit's classes were above Java 8, so it was not measured`);
      continue;
    }
    let result: ProbeRun;
    try {
      result = await runner({
        javaHome: input.javaHome,
        library: p.library.id,
        jar: p.jar,
        ...(p.library.id === "guice" || p.library.id === "feign" ? { classpath: p.classpath } : {}),
        ...(p.opens === undefined ? {} : { opens: true, opensPackage: p.opensPackage }),
        classFile: join(input.worktree, p.top.file),
      });
      if (p.opens !== undefined) {
        notes.push(
          `${what}: probe run with --add-opens java.base/${p.opensPackage}=ALL-UNNAMED because ${p.opens}`,
        );
        emit("libraries_probe_opened", { check: LIBRARIES_CHECK, reason: p.opens });
      }
    } catch (error) {
      notRun.push(
        `${what}: the probe did not start: ${redact(error instanceof Error ? error.message : String(error))}`,
      );
      environment = true;
      continue;
    }
    if (result.timedOut) {
      notRun.push(`${what}: the probe ran past its limit of ${PROBE_LIMIT_MS / 1000} s`);
      environment = true;
      continue;
    }
    const line = result.code === 0 ? parseReader(result.stdout) : undefined;
    if (line === undefined) {
      notRun.push(
        `${what}: the probe printed no result (exit ${result.code}): ${redact(result.stderr.trim().slice(-300))}`,
      );
      environment = true;
      continue;
    }
    if (line.state === "error") {
      notRun.push(
        `${what}: the library could not be asked: ${redact(line.message === "" ? "without a message" : line.message)}`,
      );
      continue;
    }
    if (line.state === "ok") {
      ok++;
      continue;
    }
    refusals.push({
      reason: "class_reader_too_old",
      evidence: libraryEvidence({
        library: p.library,
        version: jarVersion(p.jar),
        major: p.top.major,
        module: p.module,
        message: line.message,
      }),
    });
  }
  return librariesVerdict({ ok, refusals, notRun, environment, notes });
}

/** The status of the check from the counts: `passed` needs at least one measured probe. */
export function librariesVerdict(args: {
  ok: number;
  refusals: Refusal[];
  notRun: readonly string[];
  environment: boolean;
  /** Options the probes ran with, named in the detail. */
  notes?: readonly string[];
}): FrameworkResult {
  const { ok, refusals, environment } = args;
  const tail =
    args.notes === undefined || args.notes.length === 0 ? "" : `; ${args.notes.join("; ")}`;
  const notRun = args.notRun.length === 0 && ok === 0 ? ["nothing was measured"] : args.notRun;
  const check = (status: Check["status"], detail: string, cause?: "environment"): Check => ({
    name: LIBRARIES_CHECK,
    status,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
  if (refusals.length > 0)
    return {
      check: check(
        "failed",
        `${refusals.length} library(ies) too old to read the new classes${tail}`,
      ),
      refusals,
    };
  if (notRun.length > 0)
    return {
      check: check(
        "not_run",
        `${notRun.join("; ")}${tail}`,
        environment ? "environment" : undefined,
      ),
      refusals: [],
    };
  return {
    check: check("passed", `${ok} library(ies) read the new classes${tail}`),
    refusals: [],
  };
}
