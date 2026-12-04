/**
 * How a recorded batch's runs came out, from its results.jsonl: a run has the line written from its home. OK and NG are
 * for tasks/ runs, by verify() alone; a WebArena run is counted by its eval score, apart.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { scoreOf } from "../progress/board.ts";
import type { BatchRecord, RunRecord } from "./registry.ts";
import { jsonLines } from "./shared.ts";
import type { Json } from "./types.ts";

/**
 * ok and ng: a tasks/ run with a line, verified or not. scored_ok, scored_ng, unscored: a WebArena run with a line.
 * none: no line (waiting, running, interrupted, dropped, or the results are gone).
 */
type Result = "ok" | "ng" | "scored_ok" | "scored_ng" | "unscored" | "none";

export interface Outcome {
  run: RunRecord;
  result: Result;
  /** The run's line of results.jsonl. */
  row: Json;
}

export interface Summary {
  outcomes: Outcome[];
  total: number;
  /** The runs with a line. */
  done: number;
  ok: number;
  ng: number;
  webarena: { ok: number; ng: number; unscored: number };
  /** Set when runs are done but results.jsonl is not there any more. */
  missing: boolean;
}

/** The folder of a WebArena run's log and score, one per task in the batch's out. */
export const webarenaDir = (out: string, task: string): string => join(out, task.slice("webarena_".length));

function resultOf(out: string, run: RunRecord, row: Json): Result {
  if (!row) return "none";
  if (run.kind !== "webarena") return row.verified === true ? "ok" : "ng";
  const score = scoreOf(webarenaDir(out, run.task));
  if (!score || (score.score === null && score.status === null)) return "unscored";
  return score.status === "success" || (score.status === null && score.score === 1) ? "scored_ok" : "scored_ng";
}

export function summarize(batch: BatchRecord): Summary {
  const file = join(batch.out, "results.jsonl");
  const lines = new Map<string, Json>(jsonLines(file).map((row) => [row.home, row]));
  const outcomes = batch.runs.map((run) => {
    const row = (run.home && lines.get(run.home)) || null;
    return { run, row, result: resultOf(batch.out, run, row) };
  });
  const count = (result: Result) => outcomes.filter((one) => one.result === result).length;
  return {
    outcomes,
    total: outcomes.length,
    done: outcomes.length - count("none"),
    ok: count("ok"),
    ng: count("ng"),
    webarena: { ok: count("scored_ok"), ng: count("scored_ng"), unscored: count("unscored") },
    missing: batch.runs.some((run) => run.state === "done") && !existsSync(file),
  };
}
