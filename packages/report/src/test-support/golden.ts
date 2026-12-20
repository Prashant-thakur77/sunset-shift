import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "@sunset-shift/core/test-support";
import { runEvals } from "../evals.js";
import { collectFacts, type NightFacts } from "../facts.js";
import { type RenderedReport, renderAll, templateSummary } from "../render.js";
import { EPOCH, fullNight, makeNight, sourcesFor } from "./fixtures.js";

/** Where the golden files of the fixture night are. Update them with `scripts/update-golden.test.ts`. */
export const GOLDEN_DIR = join(REPO_ROOT, "packages", "report", "src", "test-support", "golden");

export interface FixtureOutputs {
  facts: NightFacts;
  rendered: RenderedReport;
  plainLog: string;
}

/** The fixture night rendered with the template summary line and no model. */
export async function fixtureOutputs(): Promise<FixtureOutputs> {
  const night = makeNight();
  await fullNight(night);
  const sources = sourcesFor(night);
  const evals = await runEvals(collectFacts(EPOCH, sources), {
    epoch: EPOCH,
    emit: () => undefined,
    env: {},
  });
  const facts = collectFacts(EPOCH, { ...sources, evals });
  return {
    facts,
    rendered: renderAll(facts, templateSummary(facts)),
    plainLog: readFileSync(join(night.runDir, "night-shift.log"), "utf8"),
  };
}

/** The golden files and what each holds. */
export const GOLDEN_FILES = {
  "report.txt": (o: FixtureOutputs) => o.rendered.text,
  "report.md": (o: FixtureOutputs) => o.rendered.markdown,
  "report.chat.txt": (o: FixtureOutputs) => o.rendered.chat,
  "night-shift.log": (o: FixtureOutputs) => o.plainLog,
} as const;
