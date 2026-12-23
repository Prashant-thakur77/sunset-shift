/**
 * The check `framework_reads_classes`: the Spring of the migrated module must be able to read the
 * module's new class files and to generate subclasses of its `@Configuration` classes. Spring does
 * both while an application starts, and no test of the module reaches that code. Deterministic; no
 * model. A tiny Java program (the probe) asks the module's own `spring-core` jar.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Check, compareCodeUnits, type Refusal, redact, sunsetPath } from "@sunset-shift/core";
import type { EventSink } from "./behaviour.js";
import { type ClassVersion, highestClass } from "./class-version.js";
import { sha256 } from "./inventory.js";
import { buildEnv } from "./maven.js";
import { withRunDir } from "./run-dir.js";

const run = promisify(execFile);

export const FRAMEWORK_CHECK = "framework_reads_classes";
const PROBE_CLASS = "FrameworkProbe";
const READER_ENTRY = "org/springframework/asm/ClassReader.class";
/** The probe starts one JVM and reads one class: 60 s is its time limit. */
export const PROBE_LIMIT_MS = 60_000;
/** The probe prints two short lines; 64 KiB bounds anything else the JVM prints. */
const PROBE_MAX_BUFFER = 64 * 1024;
/** Spring 5.3.3 is the first version that reads and generates on Java 17. */
const LAST_JAVA_WITH_VERSIONS = 61;

export const PROBE_SOURCE = `import java.lang.reflect.InvocationTargetException;
import java.nio.file.Files;
import java.nio.file.Paths;

public class ${PROBE_CLASS} {
  public static class Base { public Base() {} }

  public static void main(String[] args) throws Exception {
    byte[] bytes = Files.readAllBytes(Paths.get(args[0]));
    System.out.println("read " + read(bytes));
    System.out.println("generate " + generate());
  }

  static String one(String text) {
    return text == null ? "" : text.replace('\\n', ' ').replace('\\r', ' ');
  }

  static Throwable root(Throwable t) {
    Throwable r = t;
    while (r.getCause() != null && r.getCause() != r) r = r.getCause();
    return r;
  }

  static boolean initFailure(Throwable t) {
    return t instanceof ExceptionInInitializerError || t instanceof NoClassDefFoundError;
  }

  static String failure(Throwable t) {
    Throwable r = root(t);
    return "fail " + r.getClass().getSimpleName() + ": " + one(r.getMessage());
  }

  static String read(byte[] bytes) {
    try {
      Class<?> reader = Class.forName("org.springframework.asm.ClassReader");
      reader.getConstructor(byte[].class).newInstance((Object) bytes);
      return "ok";
    } catch (InvocationTargetException e) {
      Throwable t = e.getCause() == null ? e : e.getCause();
      if (t instanceof IllegalArgumentException) return "fail " + one(t.getMessage());
      if (initFailure(t)) return failure(t);
      return "error " + t;
    } catch (ClassNotFoundException | NoSuchMethodException e) {
      return "error " + e;
    } catch (Throwable t) {
      return initFailure(t) ? failure(t) : "error " + t;
    }
  }

  static String generate() {
    Object enhancer;
    java.lang.reflect.Method create;
    try {
      Class<?> en = Class.forName("org.springframework.cglib.proxy.Enhancer");
      Class<?> callback = Class.forName("org.springframework.cglib.proxy.Callback");
      Class<?> noop = Class.forName("org.springframework.cglib.proxy.NoOp");
      enhancer = en.getConstructor().newInstance();
      en.getMethod("setSuperclass", Class.class).invoke(enhancer, Base.class);
      en.getMethod("setCallback", callback).invoke(enhancer, noop.getField("INSTANCE").get(null));
      create = en.getMethod("create");
    } catch (ClassNotFoundException | NoSuchMethodException | NoSuchFieldException e) {
      return "error " + e;
    } catch (Throwable t) {
      // The static initializer of a CGLIB class failed (Spring 4.3 and 5.0 on Java 17): not an error of the probe.
      return failure(t);
    }
    try {
      Object made = create.invoke(enhancer);
      return made instanceof Base ? "ok" : "error not a subclass";
    } catch (Throwable t) {
      return failure(t);
    }
  }
}
`;

export interface ProbeRequest {
  javaHome: string;
  /** The `spring-core` jar (or a directory that stands in for it in tests). */
  springJar: string;
  /** Absolute path of the production class to read. */
  classFile: string;
  /** Run with `--add-opens java.base/java.lang=ALL-UNNAMED`, as the module's packaging does. */
  opens?: boolean;
}

export interface ProbeRun {
  stdout: string;
  code: number;
  timedOut: boolean;
  stderr: string;
}

/** Runs the probe. Injected in tests, which need no JDK. */
export type ProbeRunner = (request: ProbeRequest) => Promise<ProbeRun>;

/** Compiles the probe once with `javaHome`, below `SUNSET_HOME/framework-probe/<source hash>`. */
export const compileProbe = (javaHome: string): Promise<string> =>
  compileJava(javaHome, PROBE_CLASS, PROBE_SOURCE);

/** Compiles `source` (class `className`) once, below `SUNSET_HOME/framework-probe/<source hash>`. Shared with `class-reader.ts`. */
export async function compileJava(
  javaHome: string,
  className: string,
  source: string,
): Promise<string> {
  const dir = sunsetPath(["framework-probe", sha256(source).slice(0, 16)]);
  const done = join(dir, `${className}.class`);
  if (
    await stat(done).then(
      (s) => s.size > 0,
      () => false,
    )
  )
    return dir;
  await rm(dir, { recursive: true, force: true });
  // A private folder renamed into place: a parallel process never sees a half-written class file.
  await mkdir(dirname(dir), { recursive: true });
  const work = await mkdtemp(`${dir}.tmp-`);
  try {
    const file = join(work, `${className}.java`);
    await writeFile(file, source);
    // One small file: 2 minutes and 4 MiB of compiler messages are ample.
    await withRunDir("harness-runs", (tmp) =>
      run(
        join(javaHome, "bin", "javac"),
        [`-J-Djava.io.tmpdir=${tmp}`, "-nowarn", "-encoding", "UTF-8", "-d", work, file],
        { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, TMPDIR: tmp } },
      ),
    );
    await rename(work, dir).catch(() => undefined);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return dir;
}

/** The real runner: the new JDK, no JVM option, class path `<probe>:<spring-core>`. */
export const runProbe: ProbeRunner = async ({ javaHome, springJar, classFile, opens }) =>
  runJavaProgram({
    javaHome,
    probeDir: await compileProbe(javaHome),
    className: PROBE_CLASS,
    classpath: [springJar],
    // Only when the module's own packaging opens java.lang for the application.
    jvmArgs: opens === undefined ? [] : ["--add-opens", "java.base/java.lang=ALL-UNNAMED"],
    args: [classFile],
  });

export interface JavaProgram {
  javaHome: string;
  probeDir: string;
  className: string;
  /** Class path entries after the probe folder; passed as one array element, never a shell string. */
  classpath: readonly string[];
  jvmArgs: readonly string[];
  args: readonly string[];
}

/** Runs a compiled probe with the new JDK: 60 s limit, 64 KiB of output, a run folder for temp files. */
export async function runJavaProgram(program: JavaProgram): Promise<ProbeRun> {
  const { javaHome, probeDir, className } = program;
  return withRunDir("harness-runs", async (runDir) => {
    const env = await buildEnv(runDir, javaHome);
    try {
      const { stdout, stderr } = await run(
        join(javaHome, "bin", "java"),
        [
          ...program.jvmArgs,
          "-cp",
          [probeDir, ...program.classpath].join(delimiter),
          className,
          ...program.args,
        ],
        {
          cwd: env.TMPDIR,
          env,
          timeout: PROBE_LIMIT_MS,
          killSignal: "SIGKILL",
          maxBuffer: PROBE_MAX_BUFFER,
        },
      );
      return { stdout, stderr, code: 0, timedOut: false };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean };
      if (e.killed) return { stdout: "", stderr: "", code: -1, timedOut: true };
      if (typeof e.code !== "number") throw error;
      return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code, timedOut: false };
    }
  });
}

export interface ProbeLine {
  state: "ok" | "fail" | "error";
  message: string;
}

/** The two result lines of the probe, or undefined when one is missing. */
export function parseProbe(stdout: string): { read: ProbeLine; generate: ProbeLine } | undefined {
  const find = (key: string): ProbeLine | undefined => {
    for (const line of stdout.split("\n")) {
      if (!line.startsWith(`${key} `)) continue;
      const rest = line.slice(key.length + 1).trim();
      if (rest === "ok") return { state: "ok", message: "" };
      // A state without a text is trimmed to the bare word: it has an empty message.
      if (rest === "fail") return { state: "fail", message: "" };
      if (rest === "error") return { state: "error", message: "" };
      if (rest.startsWith("fail ")) return { state: "fail", message: rest.slice(5) };
      if (rest.startsWith("error ")) return { state: "error", message: rest.slice(6) };
    }
    return undefined;
  };
  const read = find("read");
  const generate = find("generate");
  return read === undefined || generate === undefined ? undefined : { read, generate };
}

/** Whether the zip file at `path` lists an entry `name` (central directory only). */
export async function jarHas(path: string, name: string): Promise<boolean> {
  let data: Buffer;
  try {
    data = await readFile(path);
  } catch {
    return false;
  }
  // The end-of-central-directory record is within the last 64 KiB + 22 bytes.
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65_535); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return false;
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  for (let i = 0; i < count && at + 46 <= data.length; i++) {
    if (data.readUInt32LE(at) !== 0x02014b50) return false;
    const nameLength = data.readUInt16LE(at + 28);
    const extra = data.readUInt16LE(at + 30);
    const comment = data.readUInt16LE(at + 32);
    if (data.subarray(at + 46, at + 46 + nameLength).toString("latin1") === name) return true;
    at += 46 + nameLength + extra + comment;
  }
  return false;
}

const SCAN_TOKENS = [
  "org/springframework/context/annotation/ComponentScan",
  "org/springframework/boot/autoconfigure/SpringBootApplication",
  "org/springframework/boot/autoconfigure/EnableAutoConfiguration",
  "org/springframework/boot/SpringApplication",
] as const;
const CONFIGURATION = "org/springframework/context/annotation/Configuration;";
const ASPECT = "org/aspectj/lang/annotation/Aspect;";
const ASPECT_PARTNERS = [
  "org/springframework/stereotype/Component;",
  "org/springframework/stereotype/Service;",
  "org/springframework/stereotype/Repository;",
  "org/springframework/stereotype/Controller;",
  "org/springframework/web/bind/annotation/RestController;",
  "org/springframework/web/bind/annotation/ControllerAdvice;",
  "org/springframework/web/bind/annotation/RestControllerAdvice;",
] as const;
/** Annotations that make Spring read a class on its own; `@Configuration` is also enhanced. */
const CARRIED = [...ASPECT_PARTNERS, CONFIGURATION] as const;
const ANNOTATION_CONTEXT =
  "org/springframework/context/annotation/AnnotationConfigApplicationContext";

/**
 * What the class files refer to. The annotation descriptors sit in the constant pool as UTF-8
 * (`Lorg/...;`), not as class constants, so the bytes are searched for the ASCII names.
 */
export function springUse(classTexts: readonly string[]): {
  scans: boolean;
  configuration: boolean;
} {
  const has = (token: string): boolean => classTexts.some((t) => t.includes(token));
  const configuration = has(CONFIGURATION);
  return { scans: startsScan(classTexts) || carriesSpringClass(classTexts), configuration };
}

/** Whether a class starts a scan itself (the program has its own entry point). */
export function startsScan(classTexts: readonly string[]): boolean {
  const has = (token: string): boolean => classTexts.some((t) => t.includes(token));
  return SCAN_TOKENS.some(has) || (has(CONFIGURATION) && has(ANNOTATION_CONTEXT));
}

/**
 * Whether a class carries an annotation that makes the program using the library let Spring read
 * it. `@Aspect` counts only together with a stereotype; `@Configuration` counts alone.
 */
export function carriesSpringClass(classTexts: readonly string[]): boolean {
  const has = (token: string): boolean => classTexts.some((t) => t.includes(token));
  return CARRIED.some(has) || (has(ASPECT) && ASPECT_PARTNERS.some(has));
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { recursive: true })).map(String);
  } catch {
    return [];
  }
}

/** Whether an XML file below `src/main/resources` or `src/main/webapp` has a `component-scan`. */
async function xmlScans(moduleDir: string): Promise<boolean> {
  for (const area of ["resources", "webapp"]) {
    const base = join(moduleDir, "src", "main", area);
    for (const rel of (await listFiles(base)).sort(compareCodeUnits)) {
      if (!rel.endsWith(".xml")) continue;
      const text = await readFile(join(base, rel), "utf8").catch(() => "");
      if (text.includes("component-scan")) return true;
    }
  }
  return false;
}

/** Whether Spring loads the module's configuration by itself (`spring.factories`, `*.imports`). */
async function autoLoaded(moduleDir: string): Promise<boolean> {
  const meta = join(moduleDir, "src", "main", "resources", "META-INF");
  const top = await listFiles(meta);
  return top.some(
    (f) => f === "spring.factories" || (f.startsWith("spring/") && f.endsWith(".imports")),
  );
}

/** The module a production class belongs to: the folder above its `target/classes`, "" for the root. */
export function moduleOf(file: string): string {
  if (file.startsWith("target/classes/")) return "";
  const at = file.indexOf("/target/classes/");
  return at < 0 ? "" : file.slice(0, at);
}

export interface FrameworkInput {
  worktree: string;
  javaHome: string;
  /** Production classes of the migrated tree (`scanClasses`). */
  classes: readonly ClassVersion[];
  /** Class path of the root module, from the work copy of the behaviour checks; undefined if none. */
  classpath: readonly string[] | undefined;
  /** Class path of a module below the root (one Maven call each). */
  classpathOf?: (moduleDir: string) => Promise<readonly string[]>;
  /** The base commit's lowest class version; the old Spring is assumed to read Java 8 classes. */
  oldMajor: number;
  /** `argLine` values of the module's POMs. */
  argLines?: readonly string[];
  emit: EventSink;
  runner?: ProbeRunner;
}

export interface FrameworkResult {
  /** Undefined when the check does not apply: it is not added to the verdict. */
  check?: Check;
  refusals: Refusal[];
}

/** `spring-core-5.2.6.jar` gives `5.2.6`. */
export function springVersion(jar: string): string {
  const name = basename(jar);
  if (name.startsWith("spring-core-") && name.endsWith(".jar"))
    return name.slice("spring-core-".length, -".jar".length);
  return "unknown version";
}

function raiseText(major: number): string {
  const java = major - 44;
  return major <= LAST_JAVA_WITH_VERSIONS
    ? "Raise Spring to 5.3.3 or later (Spring Boot 2.5.5 or later) in the module that sets its version."
    : `Raise Spring to a version that supports Java ${java} in the module that sets its version.`;
}

/** The text for the worker who gets the next attempt. */
export function frameworkEvidence(args: {
  version: string;
  major: number;
  module: string;
  failed: "read" | "generate";
  message: string;
  argLines: readonly string[];
  /** The module is a library: it has no program of its own, a program that uses it fails. */
  library?: boolean;
}): string {
  const java = args.major - 44;
  const where = args.module === "" ? "" : ` (module ${args.module})`;
  const message = args.message === "" ? "without a message" : args.message;
  const head = args.library
    ? args.failed === "read"
      ? `Spring ${args.version} cannot read Java ${java} class files (${message}), so a program that uses these classes fails while Spring reads them.`
      : `Spring ${args.version} cannot generate subclasses of @Configuration classes on Java ${java} (${message}), so a program that uses these classes fails when it starts.`
    : args.failed === "read"
      ? `Spring ${args.version} cannot read Java ${java} class files (${message}), so the application fails while it scans for components.`
      : `Spring ${args.version} cannot generate subclasses of @Configuration classes on Java ${java} (${message}), so the application fails when it starts. Spring 4.3 and 5.0 need java.base/java.lang opened (--add-opens java.base/java.lang=ALL-UNNAMED): put the manifest entry \`Add-Opens: java.base/java.lang\` in the executable JAR, or use a newer Spring.`;
  const opens = args.argLines.some((l) => l.includes("--add-opens") && l.includes("java.lang"))
    ? " The JVM option in the test configuration does not reach the application."
    : "";
  return redact(`${head}${opens} ${raiseText(args.major)}${where}`);
}

/**
 * Why the application runs with `java.lang` opened, or undefined: the POM gives the jar an
 * `Add-Opens` manifest entry (`java -jar` reads it), or the module is a `war` without the
 * `spring-boot-maven-plugin` (the server that runs it opens the package).
 */
export async function openedBy(moduleDir: string, pkg = "java.lang"): Promise<string | undefined> {
  const pom = await readFile(join(moduleDir, "pom.xml"), "utf8").catch(() => "");
  const entry = `java.base/${pkg}`;
  // Each <Add-Opens> value is a list separated by white space; the entry must equal one item.
  const listed = [...pom.matchAll(/<Add-Opens>([^<]*)<\/Add-Opens>/g)].some((m) =>
    (m[1] ?? "").split(/\s+/).includes(entry),
  );
  if (listed) return `the POM gives the jar an Add-Opens manifest entry for ${entry}`;
  if (
    pkg === "java.lang" &&
    pom.includes("<packaging>war</packaging>") &&
    !pom.includes("spring-boot-maven-plugin")
  )
    return `the module is a war without the spring-boot-maven-plugin, so the server that runs it opens ${pkg}`;
  return undefined;
}

interface Candidate {
  opens?: string;
  /** Found only through classes that carry Spring annotations: no program of its own. */
  library?: boolean;
  module: string;
  classes: ClassVersion[];
  classpath: readonly string[] | undefined;
  failure?: string;
}

/** Runs the check on every module with production classes. */
export async function checkFramework(input: FrameworkInput): Promise<FrameworkResult> {
  const { emit } = input;
  const skip = (detail: string): FrameworkResult => {
    emit("check_skipped", { check: FRAMEWORK_CHECK, detail });
    return { refusals: [] };
  };
  const groups = new Map<string, ClassVersion[]>();
  for (const c of input.classes) {
    const key = moduleOf(c.file);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const candidates: Candidate[] = [];
  for (const module of [...groups.keys()].sort(compareCodeUnits)) {
    const classes = groups.get(module) ?? [];
    const dir = join(input.worktree, module);
    const texts = await Promise.all(
      classes.map(async (c) =>
        readFile(join(input.worktree, c.file)).then(
          (b) => b.toString("latin1"),
          () => "",
        ),
      ),
    );
    const use = springUse(texts);
    const xml = await xmlScans(dir);
    const auto = use.configuration && (await autoLoaded(dir));
    if (use.scans || xml || auto) {
      // A library has no program of its own: its POM says nothing about how the user's program runs.
      const library = !startsScan(texts) && !xml && !auto;
      const opens = library ? undefined : await openedBy(dir);
      candidates.push({
        module,
        classes,
        classpath: undefined,
        ...(library ? { library } : {}),
        ...(opens === undefined ? {} : { opens }),
      });
    }
  }
  if (candidates.length === 0) return skip("no production class is read or scanned by Spring");
  // The class path: the root module's from the behaviour checks' work copy, the others by Maven.
  for (const c of candidates) {
    if (c.module === "") {
      c.classpath = input.classpath;
    } else if (input.classpathOf !== undefined) {
      try {
        c.classpath = await input.classpathOf(c.module);
      } catch (error) {
        c.failure = redact(error instanceof Error ? error.message : String(error));
      }
    }
  }
  const probes: { candidate: Candidate; jar: string }[] = [];
  const notRun: string[] = [];
  let anyClasspath = false;
  for (const c of candidates) {
    const where = c.module === "" ? "the module" : `module ${c.module}`;
    if (c.classpath === undefined) {
      notRun.push(`${where}: ${c.failure ?? "no class path was resolved"}`);
      continue;
    }
    anyClasspath = true;
    let jar: string | undefined;
    for (const entry of c.classpath) {
      if (entry.endsWith(".jar") && (await jarHas(entry, READER_ENTRY))) {
        jar = entry;
        break;
      }
    }
    if (jar !== undefined) probes.push({ candidate: c, jar });
  }
  if (probes.length === 0 && notRun.length === 0)
    return skip(
      anyClasspath ? "no jar of the class path holds Spring's ClassReader" : "no class path",
    );
  emit("check_started", { check: FRAMEWORK_CHECK });
  const runner = input.runner ?? runProbe;
  const refusals: Refusal[] = [];
  let ok = 0;
  let environment = false;
  const optionNotes: string[] = [];
  for (const { candidate, jar } of probes) {
    const where = candidate.module === "" ? "the module" : `module ${candidate.module}`;
    // The groups are built from the class list, so a candidate always has a class and this case
    // cannot be expressed through the input; the tests of `frameworkVerdict` cover the outcome.
    const top = highestClass(candidate.classes);
    if (top === undefined) {
      notRun.push(`${where}: no class was read, so Spring was not measured`);
      continue;
    }
    if (input.oldMajor > 52) {
      notRun.push(
        `${where}: the base commit's classes were above Java 8, so its Spring was not measured`,
      );
      continue;
    }
    let result: ProbeRun;
    try {
      result = await runner({
        javaHome: input.javaHome,
        springJar: jar,
        classFile: join(input.worktree, top.file),
        ...(candidate.opens === undefined ? {} : { opens: true }),
      });
      if (candidate.opens !== undefined) {
        optionNotes.push(
          `${where}: probe run with --add-opens java.base/java.lang=ALL-UNNAMED because ${candidate.opens}`,
        );
        emit("framework_probe_opened", { check: FRAMEWORK_CHECK, reason: candidate.opens });
      }
    } catch (error) {
      notRun.push(
        `${where}: the probe did not start: ${redact(error instanceof Error ? error.message : String(error))}`,
      );
      environment = true;
      continue;
    }
    if (result.timedOut) {
      notRun.push(`${where}: the probe ran past its limit of ${PROBE_LIMIT_MS / 1000} s`);
      environment = true;
      continue;
    }
    const parsed = result.code === 0 ? parseProbe(result.stdout) : undefined;
    if (parsed === undefined) {
      notRun.push(
        `${where}: the probe printed no result (exit ${result.code}): ${redact(result.stderr.trim().slice(-300))}`,
      );
      environment = true;
      continue;
    }
    if (parsed.read.state === "error" || parsed.generate.state === "error") {
      const line = parsed.read.state === "error" ? parsed.read : parsed.generate;
      notRun.push(
        `${where}: the probe could not ask Spring: ${redact(line.message === "" ? "without a message" : line.message)}`,
      );
      environment = true;
      continue;
    }
    const failed =
      parsed.read.state === "fail"
        ? "read"
        : parsed.generate.state === "fail"
          ? "generate"
          : undefined;
    if (failed === undefined) {
      ok++;
      continue;
    }
    refusals.push({
      reason: "framework_too_old",
      evidence: frameworkEvidence({
        version: springVersion(jar),
        major: top.major,
        module: candidate.module,
        failed,
        message: failed === "read" ? parsed.read.message : parsed.generate.message,
        argLines: input.argLines ?? [],
        ...(candidate.library ? { library: true } : {}),
      }),
    });
  }
  return frameworkVerdict({ ok, refusals, notRun, optionNotes, environment });
}

/** The status of the check from the counts: `passed` needs at least one measured probe. */
export function frameworkVerdict(args: {
  ok: number;
  refusals: Refusal[];
  notRun: readonly string[];
  optionNotes: readonly string[];
  environment: boolean;
}): FrameworkResult {
  const { ok, refusals, optionNotes, environment } = args;
  const notRun = args.notRun.length === 0 && ok === 0 ? ["nothing was measured"] : args.notRun;
  if (refusals.length > 0) {
    return {
      check: {
        name: FRAMEWORK_CHECK,
        status: "failed",
        detail: [
          `${refusals.length} module(s): Spring is too old to read the new classes`,
          ...optionNotes,
        ].join("; "),
      },
      refusals,
    };
  }
  if (notRun.length > 0) {
    return {
      check: {
        name: FRAMEWORK_CHECK,
        status: "not_run",
        detail: [...notRun, ...optionNotes].join("; "),
        ...(environment ? { cause: "environment" as const } : {}),
      },
      refusals: [],
    };
  }
  return {
    check: {
      name: FRAMEWORK_CHECK,
      status: "passed",
      detail: [
        `Spring reads the classes and generates subclasses in ${ok} module(s)`,
        ...optionNotes,
      ].join("; "),
    },
    refusals: [],
  };
}
