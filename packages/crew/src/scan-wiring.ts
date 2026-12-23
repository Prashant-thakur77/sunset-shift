/**
 * The real wiring of `scan`, shared by `sunset scan` and the `sunset-shift` npm package: output and
 * error text pass through `redact`, and the scan runs with the given environment.
 */
import { type EnvSource, redact } from "@sunset-shift/core";
import { type Cloner, runScanCommand } from "./scan-command.js";

export interface ScanWiring {
  repository: string;
  json: boolean;
  env: EnvSource;
  out: (text: string) => void;
  err: (text: string) => void;
  clone?: Cloner;
  standalone?: boolean;
}

export function runScanWired(wiring: ScanWiring): Promise<number> {
  const { env } = wiring;
  return runScanCommand({
    repository: wiring.repository,
    json: wiring.json,
    env,
    out: (text) => wiring.out(redact(text, env)),
    err: (text) => wiring.err(redact(text, env)),
    ...(wiring.clone === undefined ? {} : { clone: wiring.clone }),
    ...(wiring.standalone === true ? { standalone: true } : {}),
  });
}
