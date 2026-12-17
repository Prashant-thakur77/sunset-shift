import { describe, expect, it } from "vitest";
import { errorSignature, normaliseError } from "./signature.js";

const a = `[ERROR] /home/ann/work/billing/src/main/java/com/acme/billing/Invoice.java:[42,17] cannot find symbol
  symbol: class InvoiceMapper
[ERROR] package javax.xml.bind does not exist (maven 3.9.6, commit 3f2a9c1d)`;
const b = `[ERROR] C:\\ci\\orders\\src\\main\\java\\org\\shop\\orders\\Order.java:[7,3] cannot find symbol
  symbol: class OrderMapper
[ERROR] package javax.xml.bind does not exist (maven 3.8.1, commit 9b8e7d6a)`;

describe("errorSignature", () => {
  it("is the same for one error in two projects", () => {
    expect(errorSignature(a)).toBe(errorSignature(b));
    expect(errorSignature(a)).toMatch(/^sig-[0-9a-f]{16}$/);
  });

  it("does not depend on the order of lines", () => {
    const flipped = a.split("\n").reverse().join("\n");
    expect(errorSignature(flipped)).toBe(errorSignature(a));
  });

  it("differs for another error", () => {
    expect(errorSignature("[ERROR] package javax.activation does not exist")).not.toBe(
      errorSignature(a),
    );
  });

  it("removes paths, line numbers, versions, ids and quoted names", () => {
    const text = normaliseError(
      "Error in Foo.java:12:5 version 1.2.3-SNAPSHOT 'Secret' com.acme.core.Thing uuid 123e4567-e89b-12d3-a456-426614174000\n\n",
    );
    expect(text).toBe("error in <file> version <version> <id> <id> uuid <uuid>");
  });

  it("keeps platform and framework names", () => {
    expect(normaliseError("java.lang.NoSuchMethodError org.springframework.boot.Foo")).toBe(
      "java.lang.nosuchmethoderror org.springframework.boot.foo",
    );
  });

  it("keeps at most twenty lines", () => {
    const many = Array.from({ length: 40 }, (_, i) => `problem ${"x".repeat(i + 1)}`).join("\n");
    expect(normaliseError(many).split("\n")).toHaveLength(20);
  });
});
