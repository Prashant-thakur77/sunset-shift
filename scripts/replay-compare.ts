// CI step: compares a candidate subagent session with its baseline and fails on a regression.
// Usage: tsx scripts/replay-compare.ts --store <sessions.json> --baseline <id> --candidate <id>
import {
  parseReplayCompareArgs,
  replayCompare,
} from "../packages/tools/src/delegated/replay-compare.js";

const result = await replayCompare(parseReplayCompareArgs(process.argv.slice(2)));
process.stdout.write(result.output);
process.exitCode = result.exitCode;
