/**
 * Reads the homes of finished research/batch.ts folders again and prints MULTI_SESSION for each: a second session
 * can start after the batch has ended. Reads only; results.jsonl is left as it is. Not shipped.
 * `node research/batch-sessions.ts DIR [DIR...]`
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { multiSessionLines, refreshSessions } from "./batch/sessions.ts";
import { jsonLines } from "./batch/shared.ts";
import type { Json } from "./batch/types.ts";

export function batchSessions(dirs: string[], out: (text: string) => void): void {
  if (dirs.length === 0) throw new Error("usage: node research/batch-sessions.ts DIR [DIR...]");
  // Checked before any output, so a mistyped DIR is not read as a batch with nothing to report.
  const missing = dirs.filter((dir) => !existsSync(join(dir, "results.jsonl")));
  if (missing.length > 0) throw new Error(`No results.jsonl in: ${missing.join(", ")}`);
  const all: Json[] = [];
  let webarena = 0;
  const report = (rows: Json[]) => {
    for (const line of multiSessionLines(rows)) out(line);
  };
  for (const dir of dirs.map((one) => resolve(one))) {
    const rows = jsonLines(join(dir, "results.jsonl"));
    const research = rows.filter((row) => !row.task.startsWith("webarena_"));
    webarena += rows.length - research.length;
    refreshSessions(dir, research, out);
    out(`DIR ${dir}`);
    report(research);
    all.push(...research);
  }
  if (dirs.length > 1) {
    out("TOTAL");
    report(all);
  }
  if (webarena > 0) out(`WEBARENA_SKIPPED ${webarena} run(s): their sessions are not counted`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  batchSessions(process.argv.slice(2), (text) => process.stdout.write(`${text}\n`));
}
