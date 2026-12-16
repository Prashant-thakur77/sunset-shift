import { describe, expect, it } from "vitest";
import { countDirectAssertions, inventoryJava, isAssertionName } from "./inventory.js";
import { classify, JavaParseError, parseJava, tokenize } from "./java-source.js";

const counts = (body: string) => {
  const m = inventoryJava("T.java", `class T { @Test void t() { ${body} } }`)[0];
  return { effective: m?.assertions, trivial: m?.trivialAssertions };
};

describe("java source", () => {
  it("classifies tokens", () => {
    expect(["x", "assert", "true", '"s"', "1L", ".5", "{"].map(classify)).toEqual([
      "ident",
      "keyword",
      "literal",
      "literal",
      "literal",
      "literal",
      "symbol",
    ]);
  });

  it("refuses a file that does not parse completely", () => {
    expect(() => tokenize("class A {\n void f( {\n}")).toThrow(JavaParseError);
    expect(() =>
      tokenize("class A {} garbage", () => ({
        children: { a: [{ image: "class", startOffset: 0 }] },
      })),
    ).toThrow("not parsed completely");
    expect(() =>
      tokenize("class", () => ({ children: { a: [{ image: "klass", startOffset: 0 }] } })),
    ).toThrow("does not match");
  });

  it("parses Java 8 to 21 syntax", () => {
    const src = `package p.q;
import java.util.*;
@SuppressWarnings("x")
public sealed interface Shape permits Circle {}
record Circle(double r) implements Shape { Circle { if (r < 0) throw new IllegalArgumentException(); } }
enum E { A(1) { void f() {} }, B(2); final int v; E(int v) { this.v = v; } }
final class Util {
  static <T> List<Map<String, List<T>>> f(T a, Map<String, List<T>> b) {
    var s = """
      assertTrue(false)
      """;
    Object o = a;
    if (o instanceof String str && !str.isEmpty()) {}
    return switch (s.length()) { case 0 -> List.of(); default -> { yield null; } };
  }
  Runnable r = () -> { int x = 1; };
  static { int y = 2; }
  class Inner { void g() {} }
}
`;
    const file = parseJava(src);
    expect(file.packageName).toBe("p.q");
    expect(file.classes.map((c) => c.name)).toEqual([
      "p.q.Shape",
      "p.q.Circle",
      "p.q.E",
      "p.q.Util",
      "p.q.Util$Inner",
    ]);
    expect(file.methods.map((m) => `${m.name}/${m.paramCount}`)).toEqual(["E/1", "f/2", "g/0"]);
  });
});

describe("assertion counting", () => {
  it("recognises the assertion libraries", () => {
    expect(
      [
        "assertEquals",
        "assertThat",
        "verify",
        "verifyNoMoreInteractions",
        "fail",
        "assertThrows",
      ].every(isAssertionName),
    ).toBe(true);
    expect(["assertion", "verifier", "failure", "check"].some(isAssertionName)).toBe(false);
    expect(
      counts(
        'assertEquals(1, f()); assertThat(x).isEqualTo(2); assertThat(y, is(3)); verify(m).run(); assert x > 0 : "m"; Truth.assertWithMessage("m").that(x).isTrue(); fail("no");',
      ),
    ).toEqual({
      effective: 7,
      trivial: 0,
    });
  });

  it("ignores comments and strings", () => {
    expect(counts('// assertTrue(x);\n /* assertTrue(y); */ String s = "assertTrue(z)";')).toEqual({
      effective: 0,
      trivial: 0,
    });
  });

  it("treats assertions that cannot fail as trivial", () => {
    expect(
      counts(
        'assertTrue(true); assertFalse(false, "m"); assertEquals(a, a); assertEquals("m", b, b); assertThat(true).isTrue(); assertThat(x); assertThat(c).isEqualTo(c); assertTrue(Boolean.TRUE); assert true; assertDoesNotThrow(() -> {}); assertThat(1, is(1));',
      ),
    ).toEqual({ effective: 0, trivial: 11 });
    expect(countDirectAssertions([])).toEqual({ effective: 0, trivial: 0 });
    expect(counts("assertNotNull(this); assertNotNull(new Object());")).toEqual({
      effective: 2,
      trivial: 0,
    });
  });

  it("counts helpers, expected and timeout, and finds test kinds and disabled tests", () => {
    const src = `package p;
@Disabled class Off { @Test void a() { check(1); } }
class T extends junit.framework.TestCase {
  public void testOne() { helper(); helper(); }
  public void testWithArg(int x) {}
  void helper() { assertTrue(ok()); this.deeper(); }
  void deeper() { assertNotNull(v); helper(); }
  @org.junit.Test(expected = E.class, timeout = 10) public void legacy() {}
  @Ignore @Test public void off() { assertEquals(1, x); }
  @ParameterizedTest void p(int a) {}
  @RepeatedTest(2) void r() {}
  @TestFactory Object f() { return null; }
  @Nested class N { @Test void n() { other.helper(); } }
}
`;
    const methods = inventoryJava("p/T.java", src);
    const by = Object.fromEntries(methods.map((m) => [m.name, m]));
    expect(Object.keys(by)).toEqual(["a", "testOne", "legacy", "off", "p", "r", "f", "n"]);
    expect(by.a?.disabled).toBe("@Disabled on Off");
    expect(by.testOne?.assertions).toBe(4);
    expect(by.testOne?.kind).toBe("TestCase");
    expect(by.legacy?.assertions).toBe(2);
    expect(by.off?.disabled).toBe("@Ignore");
    expect(by.n?.testId).toBe("p.T$N#n");
    expect(by.n?.assertions).toBe(0);
    expect(by.p?.id).toBe("p.T#p/1");
  });
});
