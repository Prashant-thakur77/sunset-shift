import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ConfigError, type ConfigIssue } from "./config.js";

/** `config/eol.json`: end-of-life dates for the burn-down in the sunrise report. */
export const EOL_FILE = "config/eol.json";

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "must be a YYYY-MM-DD date" })
  .refine((text) => !Number.isNaN(Date.parse(`${text}T00:00:00Z`)), {
    error: "must be a real date",
  });

const eolSchema = z.strictObject({
  /** Where the dates were retrieved from. */
  source: z.string().min(1),
  /** The day they were retrieved. */
  retrieved: isoDate,
  entries: z
    .array(
      z.strictObject({
        product: z.string().min(1),
        cycle: z.string().min(1),
        support: z.string().min(1),
        endOfLife: isoDate,
        /** The vendor's official page for this date; left out where it is not known. */
        source: z.url().optional(),
      }),
    )
    .min(1),
});

export type EolConfig = z.infer<typeof eolSchema>;
export type EolEntry = EolConfig["entries"][number];

export function parseEol(text: string, file: string = EOL_FILE): EolConfig {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new ConfigError(file, [{ field: "(file)", message: "is not valid JSON" }]);
  }
  const result = eolSchema.safeParse(data);
  if (!result.success) {
    const issues: ConfigIssue[] = result.error.issues.map((issue) => ({
      field: issue.path.length === 0 ? "(root)" : issue.path.map(String).join("."),
      message: issue.message,
    }));
    throw new ConfigError(file, issues);
  }
  return result.data;
}

export async function loadEol(path: string): Promise<EolConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new ConfigError(path, [{ field: "(file)", message: "cannot be read" }]);
  }
  return parseEol(text, path);
}
