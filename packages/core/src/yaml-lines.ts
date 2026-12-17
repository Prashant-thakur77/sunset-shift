/**
 * YAML with line numbers, using the same parser as `roster.yml`. Packages that validate YAML by
 * hand (recipe packs) use this to name the line of a key in their errors.
 */
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from "yaml";

export interface YamlProblem {
  line: number;
  message: string;
}

export interface LocatedYaml {
  /** Plain JavaScript value of the document; `undefined` when it had syntax errors. */
  value: unknown;
  /** Syntax errors and duplicate keys, each with its 1-based line. */
  problems: YamlProblem[];
  /**
   * 1-based line of the deepest node of `path` that exists: the key of a mapping entry, the item of
   * a sequence. The document start (line 1) when nothing of the path exists.
   */
  lineOf(path: readonly (string | number)[]): number;
}

export function parseLocatedYaml(text: string): LocatedYaml {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  const lineAt = (offset: number): number => lineCounter.linePos(offset).line;
  const problems: YamlProblem[] = doc.errors.map((error) => ({
    line: error.linePos?.[0].line ?? lineAt(error.pos[0]),
    message: error.message,
  }));
  const lineOf = (path: readonly (string | number)[]): number => {
    let node: unknown = doc.contents;
    let line = 1;
    for (const segment of path) {
      if (isMap(node)) {
        const pair = node.items.find((p) => isScalar(p.key) && p.key.value === segment);
        if (pair === undefined) break;
        const key = pair.key as Node;
        if (key.range) line = lineAt(key.range[0]);
        node = pair.value;
      } else if (isSeq(node) && typeof segment === "number") {
        const item = node.items[segment];
        if (item === undefined || item === null) break;
        const range = (item as Node).range;
        if (range) line = lineAt(range[0]);
        node = item;
      } else {
        break;
      }
    }
    return line;
  };
  return { value: problems.length > 0 ? undefined : doc.toJS(), problems, lineOf };
}
