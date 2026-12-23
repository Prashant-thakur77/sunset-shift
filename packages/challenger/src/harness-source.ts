/**
 * Java source of the check harness. It compiles with `javac -source 8 -target 8` and runs on JDK 8
 * and 17. `list <class list file>` prints one JSON line per entry point; `call <input file> <first
 * line> <call limit ms>` calls one method per input line (`key TAB method id TAB arguments`, where
 * the arguments are a JSON array of null, strings and arrays) and prints one JSON line per call.
 * After a call that runs past its limit it prints a `timeout` line and exits with status 3; the
 * caller starts it again at the next line.
 *
 * Before the first call it installs a security manager (`Guard`) that refuses target code starting
 * processes, writing or deleting files, reading files outside the JDK, the class path and the
 * exact paths below a jar's own folder that its manifest names in `Class-Path`, sockets, `exit`
 * and replacing the manager. A call that ran into a refusal prints `refused` with the permission,
 * even when the target caught the `SecurityException`. A refusal of a thread outside the running
 * call's thread group (a pooled thread, or one left over from another call) adds
 * `refused_ambiguous` to the running call's line; the caller then runs that call again alone.
 * When the manager cannot be installed it prints a `guard` line and exits with status 4 before
 * any target code runs. On JDK 9 and later the JVM must be started with
 * `-Djava.security.manager=allow`.
 */
export const HARNESS_CLASS = "SunsetHarness";

export const HARNESS_SOURCE = String.raw`import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class SunsetHarness {
  private static final Set<String> IMPLICIT = new HashSet<String>(Arrays.asList(
      "java.lang.NullPointerException", "java.lang.ArrayIndexOutOfBoundsException",
      "java.lang.StringIndexOutOfBoundsException", "java.lang.IndexOutOfBoundsException",
      "java.lang.ClassCastException", "java.lang.NegativeArraySizeException",
      "java.lang.ArrayStoreException", "java.lang.NumberFormatException"));
  private static final PrintStream OUT;
  /** The group of the call that is running, or null between calls. Read by pooled threads. */
  static volatile CallGroup running;
  /** Set by a fifth argument, parts: results of library objects also carry their getters. */
  static boolean partsMode;
  static {
    try {
      OUT = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
    } catch (UnsupportedEncodingException e) {
      throw new IllegalStateException(e);
    }
  }

  public static void main(String[] args) throws Exception {
    System.setOut(new PrintStream(new ByteArrayOutputStream()));
    partsMode = args.length > 4 && args[4].equals("parts");
    if (args[0].equals("list")) list(args[1]);
    else call(args[1], Integer.parseInt(args[2]), Long.parseLong(args[3]));
    OUT.flush();
    System.exit(0);
  }

  // ---- entry points ----
  static String typeOf(Type t) {
    if (t instanceof Class) {
      Class<?> c = (Class<?>) t;
      if (c.isArray()) {
        String inner = scalar(c.getComponentType());
        return inner == null ? null : inner + "[]";
      }
      return scalar(c);
    }
    if (t instanceof ParameterizedType) {
      ParameterizedType p = (ParameterizedType) t;
      if (p.getRawType() != List.class) return null;
      Type a = p.getActualTypeArguments()[0];
      if (!(a instanceof Class) || ((Class<?>) a).isPrimitive()) return null;
      String inner = scalar((Class<?>) a);
      return inner == null ? null : "list:" + inner;
    }
    return null;
  }

  static final Set<String> BOXED = new HashSet<String>(Arrays.asList("java.lang.Integer",
      "java.lang.Long", "java.lang.Short", "java.lang.Byte", "java.lang.Double", "java.lang.Float",
      "java.lang.Boolean", "java.lang.Character", "java.lang.String"));

  static String scalar(Class<?> c) {
    if (c.isPrimitive()) return c == void.class ? null : c.getName();
    if (BOXED.contains(c.getName())) return c.getName();
    if (c.isEnum()) {
      StringBuilder b = new StringBuilder("enum:" + c.getName() + ":");
      Object[] all = c.getEnumConstants();
      for (int i = 0; i < all.length; i++) b.append(i == 0 ? "" : "|").append(((Enum<?>) all[i]).name());
      return b.toString();
    }
    return null;
  }

  static String id(Method m) {
    StringBuilder b = new StringBuilder(m.getDeclaringClass().getName()).append('#').append(m.getName()).append('(');
    Type[] ps = m.getGenericParameterTypes();
    for (int i = 0; i < ps.length; i++) b.append(i == 0 ? "" : ",").append(ps[i].getTypeName());
    return b.append(')').toString();
  }

  static boolean entry(Class<?> c, Method m) {
    if (!Modifier.isPublic(m.getModifiers()) || m.isSynthetic() || m.isBridge()) return false;
    if (Modifier.isStatic(m.getModifiers())) return true;
    if (Modifier.isAbstract(c.getModifiers()) || c.isInterface() || c.isEnum()) return false;
    try {
      return Modifier.isPublic(c.getConstructor().getModifiers());
    } catch (NoSuchMethodException e) {
      return false;
    }
  }

  static void list(String file) throws Exception {
    for (String name : lines(file)) {
      Class<?> c;
      try {
        c = Class.forName(name, false, SunsetHarness.class.getClassLoader());
      } catch (Throwable t) {
        continue;
      }
      if (!Modifier.isPublic(c.getModifiers()) || c.isAnonymousClass() || c.isSynthetic()) continue;
      List<String> rows = new ArrayList<String>();
      for (Method m : c.getDeclaredMethods()) {
        if (!entry(c, m)) continue;
        StringBuilder b = new StringBuilder("{\"id\":").append(quote(id(m))).append(",\"params\":[");
        boolean ok = true;
        Type[] ps = m.getGenericParameterTypes();
        for (int i = 0; i < ps.length && ok; i++) {
          String t = typeOf(ps[i]);
          if (t == null) ok = false;
          else b.append(i == 0 ? "" : ",").append(quote(t));
        }
        if (ok) rows.add(b.append("]}").toString());
      }
      Collections.sort(rows);
      for (String r : rows) OUT.println(r);
    }
  }

  // ---- calls ----
  static void call(String file, int first, long limitMs) throws Exception {
    List<String> all = lines(file);
    String problem = Guard.install();
    if (problem != null) {
      OUT.println("{\"guard\":" + quote(problem) + "}");
      OUT.flush();
      Runtime.getRuntime().halt(4);
    }
    for (int n = first; n < all.size(); n++) {
      String[] parts = all.get(n).split("\t", 3);
      final String key = parts[0];
      final Method m = find(parts[1]);
      if (m == null) {
        OUT.println("{\"k\":" + quote(key) + ",\"missing\":true}");
        continue;
      }
      final Object[] args;
      try {
        args = arguments(m, new Json(parts[2]).value());
      } catch (RuntimeException e) {
        OUT.println("{\"k\":" + quote(key) + ",\"error\":" + quote(String.valueOf(e.getMessage())) + "}");
        continue;
      }
      final String[] result = new String[1];
      final CallGroup group = new CallGroup();
      Thread t = new Thread(group, new Runnable() {
        public void run() {
          result[0] = invoke(key, m, args);
        }
      }, "sunset-call");
      t.setDaemon(true);
      running = group;
      t.start();
      t.join(limitMs);
      if (t.isAlive()) {
        OUT.println("{\"k\":" + quote(key) + ",\"timeout\":true}");
        OUT.flush();
        Runtime.getRuntime().halt(3);
      }
      running = null;
      String refused = group.refused.get();
      String ambiguous = group.ambiguous.get();
      if (refused != null) OUT.println("{\"k\":" + quote(key) + ",\"refused\":" + quote(refused) + "}");
      else if (ambiguous != null) {
        // A thread outside this call's group was refused while it ran: pooled work of this call or
        // a leftover of another. The caller decides by running this entry point again alone.
        String r = result[0];
        OUT.println(r.substring(0, r.length() - 1) + ",\"refused_ambiguous\":" + quote(ambiguous) + "}");
      } else OUT.println(result[0]);
    }
  }

  static String invoke(String key, Method m, Object[] args) {
    try {
      Object target = Modifier.isStatic(m.getModifiers()) ? null : m.getDeclaringClass().getConstructor().newInstance();
      Object r = m.invoke(target, args);
      String text = m.getReturnType() == void.class ? "void" : canonical(r);
      String extra = partsMode && r != null && m.getReturnType() != void.class && plain(r) ? describe(r) : "";
      return "{\"k\":" + quote(key) + ",\"r\":" + quote(text) + extra + "}";
    } catch (InvocationTargetException e) {
      return thrown(key, e.getCause());
    } catch (Throwable e) {
      return thrown(key, e);
    }
  }

  // ---- parts of a library object (parts mode only) ----
  static boolean jdkName(String n) {
    return n.startsWith("java.") || n.startsWith("javax.") || n.startsWith("sun.")
        || n.startsWith("com.sun.") || n.startsWith("jdk.");
  }

  /** An object whose canonical text comes from its toString: no number, string, enum, array or collection. */
  static boolean plain(Object o) {
    return !(o instanceof Number || o instanceof Boolean || o instanceof Character || o instanceof String
        || o instanceof Enum || o.getClass().isArray() || o instanceof Map || o instanceof Iterable);
  }

  /** Whether the class was loaded from a JAR: its code source is a file, not a folder. */
  static boolean fromJar(Class<?> c) {
    try {
      java.security.CodeSource s = c.getProtectionDomain().getCodeSource();
      if (s == null || s.getLocation() == null || !"file".equals(s.getLocation().getProtocol())) return false;
      return new File(s.getLocation().toURI()).isFile();
    } catch (Throwable t) {
      return false;
    }
  }

  /** SHA-256 of each code source file, computed once per file and run. */
  static final Map<String, String> JAR_HASHES = new HashMap<String, String>();

  /** The SHA-256 (hex) of the file the class was loaded from, or "" when it cannot be read. */
  static String jarHash(Class<?> c) {
    try {
      File f = new File(c.getProtectionDomain().getCodeSource().getLocation().toURI());
      String path = f.getPath();
      String known = JAR_HASHES.get(path);
      if (known != null) return known;
      java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
      InputStream in = new FileInputStream(f);
      try {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
      } finally {
        in.close();
      }
      StringBuilder hex = new StringBuilder();
      for (byte x : md.digest()) hex.append(String.format("%02x", x & 0xff));
      JAR_HASHES.put(path, hex.toString());
      return hex.toString();
    } catch (Throwable t) {
      JAR_HASHES.put(String.valueOf(c.getName()), "");
      return "";
    }
  }

  static String describe(Object r) {
    try {
      Class<?> c = r.getClass();
      if (jdkName(c.getName())) return ",\"jdk\":" + shape(c);
      if (!fromJar(c)) return "";
      TreeMap<String, Method> getters = new TreeMap<String, Method>();
      for (Method g : c.getMethods()) {
        String n = g.getName();
        boolean named = (n.startsWith("get") && n.length() > 3 && !n.equals("getClass"))
            || (n.startsWith("is") && n.length() > 2);
        if (!named || g.getParameterTypes().length != 0 || g.getReturnType() == void.class
            || Modifier.isStatic(g.getModifiers()) || g.isBridge() || g.isSynthetic()) continue;
        if (!getters.containsKey(n)) getters.put(n, g);
      }
      StringBuilder b = new StringBuilder(",\"parts\":{");
      int count = 0;
      boolean cut = false;
      for (Map.Entry<String, Method> e : getters.entrySet()) {
        if (count == 40) {
          cut = true;
          break;
        }
        String v;
        try {
          try {
            e.getValue().setAccessible(true);
          } catch (Throwable ignored) {
            // Called as it is.
          }
          v = canonical(e.getValue().invoke(r));
        } catch (InvocationTargetException x) {
          v = "throws " + generated(x.getCause().getClass().getName());
        } catch (Throwable x) {
          v = "throws " + generated(x.getClass().getName());
        }
        b.append(count == 0 ? "" : ",").append(quote(e.getKey())).append(':').append(quote(v));
        count++;
      }
      b.append('}');
      String hash = jarHash(c);
      if (!hash.isEmpty()) b.append(",\"jar\":").append(quote(hash));
      if (cut) b.append(",\"cut\":true");
      return b.toString();
    } catch (Throwable t) {
      return "";
    }
  }

  /** Whether a JDK class is public, its nearest public superclass and its public interfaces. */
  static String shape(Class<?> c) {
    Class<?> sup = c.getSuperclass();
    while (sup != null && !Modifier.isPublic(sup.getModifiers())) sup = sup.getSuperclass();
    TreeSet<String> ifs = new TreeSet<String>();
    for (Class<?> k = c; k != null; k = k.getSuperclass())
      for (Class<?> i : k.getInterfaces()) if (Modifier.isPublic(i.getModifiers())) ifs.add(i.getName());
    StringBuilder b = new StringBuilder("{\"pub\":").append(Modifier.isPublic(c.getModifiers()));
    b.append(",\"sup\":").append(quote(sup == null ? "" : sup.getName())).append(",\"ifs\":[");
    int n = 0;
    for (String i : ifs) b.append(n++ == 0 ? "" : ",").append(quote(i));
    return b.append("]}").toString();
  }

  static boolean jdkFrame(Throwable e) {
    StackTraceElement[] s = e.getStackTrace();
    if (s.length == 0) return true;
    String c = s[0].getClassName();
    return c.startsWith("java.") || c.startsWith("javax.") || c.startsWith("sun.") || c.startsWith("jdk.");
  }

  static String thrown(String key, Throwable e) {
    String name = generated(e.getClass().getName());
    boolean jdk = IMPLICIT.contains(name) || e instanceof Error || jdkFrame(e);
    String out = "{\"k\":" + quote(key) + ",\"x\":" + quote(name);
    if (!jdk) {
      String msg;
      try {
        msg = e.getMessage();
      } catch (Throwable t) {
        msg = "<message threw " + generated(t.getClass().getName()) + ">";
      }
      if (msg != null) msg = withoutImplicitCauses(msg, e);
      out += ",\"msg\":" + (msg == null ? "null" : quote(stripHashes(msg)));
    }
    return out + "}";
  }

  /**
   * The JVM words the message of an implicit exception since Java 14. When another exception quotes
   * such a cause (new RuntimeException(cause) takes cause.toString()), its text is replaced by the
   * class name: first its toString(), then its own message when that is longer than 20 characters.
   * At most 20 causes are visited and a cycle ends the walk. A cause whose toString or getMessage
   * throws is skipped; the message of a cause that is not implicit stays as it is.
   */
  static String withoutImplicitCauses(String message, Throwable e) {
    String msg = message;
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<Throwable, Boolean>());
    seen.add(e);
    Throwable cause = causeOf(e);
    for (int i = 0; i < 20 && cause != null && seen.add(cause); i++) {
      String name = generated(cause.getClass().getName());
      if (IMPLICIT.contains(name)) {
        try {
          String text = cause.toString();
          if (text != null && !text.isEmpty()) msg = msg.replace(text, name);
        } catch (Throwable t) {
          // skipped
        }
        try {
          String own = cause.getMessage();
          if (own != null && own.length() > 20) msg = msg.replace(own, name);
        } catch (Throwable t) {
          // skipped
        }
      }
      cause = causeOf(cause);
    }
    return msg;
  }

  static Throwable causeOf(Throwable t) {
    try {
      return t.getCause();
    } catch (Throwable x) {
      return null;
    }
  }

  static Method find(String id) {
    int hash = id.indexOf('#');
    try {
      Class<?> c = Class.forName(id.substring(0, hash), false, SunsetHarness.class.getClassLoader());
      for (Method m : c.getDeclaredMethods()) if (id(m).equals(id) && entry(c, m)) return m;
    } catch (Throwable t) {
      return null;
    }
    return null;
  }

  static Object[] arguments(Method m, Object raw) {
    List<?> list = (List<?>) raw;
    Type[] ps = m.getGenericParameterTypes();
    if (list.size() != ps.length) throw new IllegalArgumentException("argument count");
    Object[] out = new Object[ps.length];
    for (int i = 0; i < ps.length; i++) out[i] = convert(ps[i], list.get(i));
    return out;
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  static Object convert(Type t, Object v) {
    if (t instanceof ParameterizedType) {
      if (v == null) return null;
      Class<?> e = (Class<?>) ((ParameterizedType) t).getActualTypeArguments()[0];
      List<Object> out = new ArrayList<Object>();
      for (Object x : (List<?>) v) out.add(convert(e, x));
      return out;
    }
    Class<?> c = (Class<?>) t;
    if (c.isArray()) {
      if (v == null) return null;
      List<?> l = (List<?>) v;
      Object a = Array.newInstance(c.getComponentType(), l.size());
      for (int i = 0; i < l.size(); i++) Array.set(a, i, convert(c.getComponentType(), l.get(i)));
      return a;
    }
    if (v == null) {
      if (c.isPrimitive()) throw new IllegalArgumentException("null for a primitive");
      return null;
    }
    String s = (String) v;
    if (c.isEnum()) return Enum.valueOf((Class) c, s);
    if (c == String.class) return s;
    if (c == int.class || c == Integer.class) return Integer.valueOf(s);
    if (c == long.class || c == Long.class) return Long.valueOf(s);
    if (c == short.class || c == Short.class) return Short.valueOf(s);
    if (c == byte.class || c == Byte.class) return Byte.valueOf(s);
    if (c == double.class || c == Double.class) return Double.valueOf(s);
    if (c == float.class || c == Float.class) return Float.valueOf(s);
    if (c == boolean.class || c == Boolean.class) return Boolean.valueOf(s);
    if (c == char.class || c == Character.class) return Character.valueOf(s.charAt(0));
    throw new IllegalArgumentException("type " + c.getName());
  }

  // ---- canonical text of a result ----
  static String stripHashes(String s) {
    return generated(s.replaceAll("@[0-9a-f]{1,8}\\b", "@"));
  }

  /** Class names the JVM numbers anew in each run: lambdas, JDK proxies, reflection accessors. */
  static String generated(String s) {
    String r = s.replaceAll("\\$\\$Lambda(?:\\$[0-9]+)?(?:/(?:0x[0-9a-f]+|[0-9]+))?", "\\$\\$Lambda");
    r = r.replaceAll("(?:com\\.sun\\.proxy|jdk\\.proxy[0-9]+)\\.\\$Proxy[0-9]+", "\\$Proxy");
    return r.replaceAll("Generated(Method|Constructor)Accessor[0-9]+", "Generated$1Accessor");
  }

  static String canonical(Object o) {
    if (o == null) return "null";
    if (o instanceof Double) {
      double d = (Double) o;
      return Double.isNaN(d) || Double.isInfinite(d) ? "D:" + d : "D:" + Long.toHexString(Double.doubleToRawLongBits(d));
    }
    if (o instanceof Float) {
      float f = (Float) o;
      return Float.isNaN(f) || Float.isInfinite(f) ? "F:" + f : "F:" + Integer.toHexString(Float.floatToRawIntBits(f));
    }
    if (o instanceof String) return quote((String) o);
    if (o instanceof Number || o instanceof Boolean || o instanceof Character)
      return o.getClass().getSimpleName() + ":" + o;
    if (o instanceof Enum) return ((Enum<?>) o).getDeclaringClass().getName() + "." + ((Enum<?>) o).name();
    if (o.getClass().isArray()) {
      StringBuilder b = new StringBuilder("[");
      for (int i = 0; i < Array.getLength(o); i++) b.append(i == 0 ? "" : ",").append(canonical(Array.get(o, i)));
      return b.append(']').toString();
    }
    if (o instanceof Map) {
      List<String> items = new ArrayList<String>();
      for (Map.Entry<?, ?> e : ((Map<?, ?>) o).entrySet()) items.add(canonical(e.getKey()) + "=" + canonical(e.getValue()));
      Collections.sort(items);
      return "{" + join(items) + "}";
    }
    if (o instanceof Set) {
      List<String> items = new ArrayList<String>();
      for (Object x : (Set<?>) o) items.add(canonical(x));
      Collections.sort(items);
      return "{" + join(items) + "}";
    }
    if (o instanceof Iterable) {
      List<String> items = new ArrayList<String>();
      for (Object x : (Iterable<?>) o) items.add(canonical(x));
      return "[" + join(items) + "]";
    }
    String name = generated(o.getClass().getName());
    try {
      if (o.getClass().getMethod("toString").getDeclaringClass() != Object.class)
        return name + ":" + quote(stripHashes(o.toString()));
    } catch (NoSuchMethodException e) {
      return name;
    }
    return name;
  }

  static String join(List<String> items) {
    StringBuilder b = new StringBuilder();
    for (int i = 0; i < items.size(); i++) b.append(i == 0 ? "" : ",").append(items.get(i));
    return b.toString();
  }

  static String quote(String s) {
    StringBuilder b = new StringBuilder("\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"' || c == '\\') b.append('\\').append(c);
      else if (c < 0x20 || c > 0x7e) b.append(String.format("\\u%04x", (int) c));
      else b.append(c);
    }
    return b.append('"').toString();
  }

  static List<String> lines(String file) throws IOException {
    BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8));
    try {
      List<String> out = new ArrayList<String>();
      for (String l = r.readLine(); l != null; l = r.readLine()) if (!l.isEmpty()) out.add(l);
      return out;
    } finally {
      r.close();
    }
  }

  /**
   * Refuses target code what may change the machine or reach outside the JDK and the class path.
   * The harness's own thread is exempt: it reads its input, prints and exits. Every refusal is
   * noted, so a target that catches the SecurityException is still marked.
   */
  static final class Guard extends SecurityManager {
    final Thread harness = Thread.currentThread();
    final List<String> readable = new ArrayList<String>();
    /** Paths readable as they are, nothing below them: what jar manifests name. */
    final Set<String> exact = new HashSet<String>();

    /** Installs the guard; returns why it could not, or null. */
    static String install() {
      try {
        Guard g = new Guard();
        g.root(System.getProperty("java.home"));
        File home = new File(System.getProperty("java.home"));
        if (home.getName().equals("jre")) g.root(home.getParent());
        String[] entries = System.getProperty("java.class.path").split(File.pathSeparator);
        for (String e : entries) g.root(e);
        g.manifestRoots(entries);
        g.root("/dev/random");
        g.root("/dev/urandom");
        // Load what a decision needs before the guard is in place.
        g.refusal(new FilePermission("/", "read"));
        g.refusal(new java.net.SocketPermission("localhost", "connect"));
        // JDK 11+ reads /proc/cgroups once, when the first operating system bean is made; do it before the guard.
        try {
          java.lang.management.ManagementFactory.getOperatingSystemMXBean();
        } catch (Throwable ignored) {
          // a failure here only means the first call by the target may be refused
        }
        System.setSecurityManager(g);
        return System.getSecurityManager() == g ? null : "the security manager did not stay installed";
      } catch (Throwable t) {
        return generated(t.getClass().getName()) + ": " + t.getMessage();
      }
    }

    void root(String path) throws IOException {
      if (path == null || path.isEmpty()) return;
      readable.add(new File(path).getAbsolutePath());
      readable.add(new File(path).getCanonicalPath());
    }

    /**
     * Allows what the manifests of the class path's jars name in Class-Path, resolved against the
     * jar's own location as the class loader does, following the named jars that exist, each jar
     * once. The class loader opens these while it searches for a class, which on JDK 9 and later can
     * happen during a call. An entry counts only when its canonical path lies below the canonical
     * folder of the jar that names it, so a manifest cannot open / or a private file. Only that
     * path becomes readable, also when it does not exist; neither the folder it is in nor, for a
     * directory, the files in it do.
     */
    void manifestRoots(String[] entries) throws IOException {
      Deque<File> todo = new ArrayDeque<File>();
      for (String e : entries) if (!e.isEmpty()) todo.add(new File(e).getAbsoluteFile());
      Set<String> seen = new HashSet<String>();
      while (!todo.isEmpty()) {
        File jar = todo.poll();
        if (!jar.isFile() || !seen.add(jar.getCanonicalPath())) continue;
        File folder = jar.getCanonicalFile().getParentFile();
        if (folder == null) continue;
        String below = folder.getPath().endsWith(File.separator) ? folder.getPath() : folder.getPath() + File.separator;
        for (File named : classPathOf(jar)) {
          String canonical = named.getCanonicalPath();
          if (!canonical.startsWith(below) || canonical.length() == below.length()) continue;
          exact.add(canonical);
          exact.add(named.getAbsolutePath());
          todo.add(named);
        }
      }
    }

    /**
     * The files a jar's manifest names in Class-Path. An entry that is no file: URL after resolving,
     * or cannot be parsed, is left out; a jar that cannot be read or has no manifest names none.
     */
    static List<File> classPathOf(File jar) {
      List<File> out = new ArrayList<File>();
      String value;
      try {
        java.util.jar.JarFile file = new java.util.jar.JarFile(jar, false);
        try {
          java.util.jar.Manifest m = file.getManifest();
          value = m == null ? null : m.getMainAttributes().getValue(java.util.jar.Attributes.Name.CLASS_PATH);
        } finally {
          file.close();
        }
      } catch (IOException e) {
        return out;
      }
      if (value == null) return out;
      java.net.URL base;
      try {
        base = jar.toURI().toURL();
      } catch (java.net.MalformedURLException e) {
        return out;
      }
      StringTokenizer tokens = new StringTokenizer(value);
      while (tokens.hasMoreTokens()) {
        String entry = tokens.nextToken();
        try {
          java.net.URL url = new java.net.URL(base, entry);
          if (url.getProtocol().equals("file")) out.add(new File(url.toURI()));
        } catch (java.net.MalformedURLException | java.net.URISyntaxException | IllegalArgumentException e) {
          // Left out, as the class loader leaves out an entry it cannot use.
        }
      }
      return out;
    }

    boolean mayRead(String name) {
      if (!new File(name).isAbsolute() || name.contains("..")) return false;
      if (exact.contains(name)) return true;
      for (String r : readable)
        if (name.equals(r) || name.startsWith(r.endsWith(File.separator) ? r : r + File.separator)) return true;
      return false;
    }

    /** The text of a refused permission, or null when it is allowed. */
    String refusal(java.security.Permission p) {
      String name = p.getName();
      if (p instanceof FilePermission) {
        String actions = p.getActions();
        boolean onlyRead = actions.equals("read") || actions.equals("readlink") || actions.equals("read,readlink");
        if (onlyRead && mayRead(name)) return null;
        return "java.io.FilePermission " + name + " " + actions;
      }
      if (p instanceof java.net.SocketPermission) return "java.net.SocketPermission " + name + " " + p.getActions();
      if (p instanceof RuntimePermission
          && (name.startsWith("exitVM") || name.equals("setSecurityManager") || name.equals("createSecurityManager")))
        return "java.lang.RuntimePermission " + name;
      return null;
    }

    @Override
    public void checkPermission(java.security.Permission p) {
      if (Thread.currentThread() == harness) return;
      String refused = refusal(p);
      if (refused == null) return;
      CallGroup own = null;
      for (ThreadGroup g = Thread.currentThread().getThreadGroup(); g != null; g = g.getParent()) {
        if (g instanceof CallGroup) {
          own = (CallGroup) g;
          own.refused.compareAndSet(null, refused);
          break;
        }
      }
      // A thread outside the running call's group may do that call's work (an executor made by an
      // earlier call) or be a leftover of another call: the running call is marked ambiguous.
      CallGroup current = running;
      if (current != null && current != own) current.ambiguous.compareAndSet(null, refused);
      throw new SecurityException("refused by the check harness: " + refused);
    }

    @Override
    public void checkPermission(java.security.Permission p, Object context) {
      checkPermission(p);
    }
  }

  /** One thread group per call; it holds the refusals of the call's threads and their children. */
  static final class CallGroup extends ThreadGroup {
    final java.util.concurrent.atomic.AtomicReference<String> refused =
        new java.util.concurrent.atomic.AtomicReference<String>();
    /** A refusal of a thread outside this group while this call was running. */
    final java.util.concurrent.atomic.AtomicReference<String> ambiguous =
        new java.util.concurrent.atomic.AtomicReference<String>();

    CallGroup() {
      super("sunset-call-group");
    }
  }

  /** JSON of null, strings and arrays only. */
  static final class Json {
    final String s;
    int at;

    Json(String s) {
      this.s = s;
    }

    Object value() {
      char c = s.charAt(at);
      if (c == 'n') {
        at += 4;
        return null;
      }
      if (c == '"') return string();
      if (c != '[') throw new IllegalArgumentException("bad argument JSON at " + at);
      at++;
      List<Object> out = new ArrayList<Object>();
      if (s.charAt(at) == ']') {
        at++;
        return out;
      }
      while (true) {
        out.add(value());
        char d = s.charAt(at++);
        if (d == ']') return out;
        if (d != ',') throw new IllegalArgumentException("bad argument JSON at " + at);
      }
    }

    String string() {
      StringBuilder b = new StringBuilder();
      at++;
      while (true) {
        char c = s.charAt(at++);
        if (c == '"') return b.toString();
        if (c != '\\') {
          b.append(c);
          continue;
        }
        char e = s.charAt(at++);
        switch (e) {
          case 'u': b.append((char) Integer.parseInt(s.substring(at, at + 4), 16)); at += 4; break;
          case 'n': b.append('\n'); break;
          case 't': b.append('\t'); break;
          case 'r': b.append('\r'); break;
          case 'b': b.append('\b'); break;
          case 'f': b.append('\f'); break;
          default: b.append(e);
        }
      }
    }
  }
}
`;
