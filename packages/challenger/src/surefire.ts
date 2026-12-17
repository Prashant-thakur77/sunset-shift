/**
 * Safe XML parsing and Surefire report reading. A DOCTYPE or entity declaration is refused before
 * parsing, so no entity can expand; only the five predefined entities and character references
 * are decoded. Malformed XML throws: a truncated report is never read as a pass.
 */
import { XMLParser, XMLValidator } from "fast-xml-parser";

export type XmlNode = { [key: string]: XmlValue };
export type XmlValue = string | XmlNode | XmlValue[];

const PREDEFINED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (_whole, ref: string) => {
    if (ref.startsWith("#x")) return String.fromCodePoint(Number.parseInt(ref.slice(2), 16));
    if (ref.startsWith("#")) return String.fromCodePoint(Number.parseInt(ref.slice(1), 10));
    const value = PREDEFINED[ref];
    if (value === undefined) throw new Error(`undeclared XML entity &${ref};`);
    return value;
  });
}

function decodeTree(value: unknown): XmlValue {
  if (typeof value === "string") return decodeEntities(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(decodeTree);
  const out: XmlNode = {};
  if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) out[key] = decodeTree(child);
  }
  return out;
}

export function parseXml(xml: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error("XML with a DOCTYPE or entity declaration is refused");
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`malformed XML at line ${valid.err.line}: ${valid.err.msg}`);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    processEntities: false,
    parseTagValue: false,
    parseAttributeValue: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    trimValues: true,
  });
  return decodeTree(parser.parse(xml)) as XmlNode;
}

export const asArray = (value: XmlValue | undefined): XmlValue[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

export const attr = (node: XmlValue | undefined, name: string): string | undefined => {
  if (node === undefined || typeof node === "string" || Array.isArray(node)) return undefined;
  const value = node[`@_${name}`];
  return typeof value === "string" ? value : undefined;
};

export interface TestOutcome {
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
}

/** Outcomes keyed by `binaryClassName#method`; parameterized invocations add up. */
export type TestResults = Record<string, TestOutcome>;

/** `adds(int)[2]` and `adds()` both become `adds`. */
export function methodName(name: string): string {
  const paren = name.indexOf("(");
  const bracket = name.indexOf("[");
  const cut = paren === -1 ? bracket : bracket === -1 ? paren : Math.min(paren, bracket);
  return (cut === -1 ? name : name.slice(0, cut)).trim();
}

export function readSurefireXml(xml: string, into: TestResults = {}): TestResults {
  const root = parseXml(xml);
  const suites: XmlValue[] = [...asArray(root.testsuite)];
  for (const group of asArray(root.testsuites)) {
    if (typeof group === "object" && !Array.isArray(group))
      suites.push(...asArray(group.testsuite));
  }
  if (suites.length === 0) throw new Error("not a Surefire report: no testsuite element");
  for (const suite of suites) {
    if (typeof suite !== "object" || Array.isArray(suite)) continue;
    for (const testcase of asArray(suite.testcase)) {
      const name = attr(testcase, "name");
      const className = attr(testcase, "classname") ?? attr(suite, "name");
      if (
        name === undefined ||
        className === undefined ||
        typeof testcase === "string" ||
        Array.isArray(testcase)
      ) {
        throw new Error("Surefire testcase without a name or class name");
      }
      const id = `${className}#${methodName(name)}`;
      const outcome = into[id] ?? { executed: 0, passed: 0, failed: 0, skipped: 0 };
      if (testcase.failure !== undefined || testcase.error !== undefined) {
        outcome.executed++;
        outcome.failed++;
      } else if (testcase.skipped !== undefined) {
        outcome.skipped++;
      } else {
        outcome.executed++;
        outcome.passed++;
      }
      into[id] = outcome;
    }
  }
  return into;
}

export function readSurefireReports(xmls: readonly string[]): TestResults {
  const results: TestResults = {};
  for (const xml of xmls) readSurefireXml(xml, results);
  return results;
}
