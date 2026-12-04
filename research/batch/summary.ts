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
  /** The host and model that made it, or were to. */
  host: string;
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

const outcomesOf = (batch: BatchRecord): Outcome[] => {
  const lines = new Map<string, Json>(jsonLines(join(batch.out, "results.jsonl")).map((row) => [row.home, row]));
  const host = `${batch.agent}/${batch.model ?? "-"}`;
  return batch.runs.map((run) => {
    const row = (run.home && lines.get(run.home)) || null;
    return { run, host, row, result: resultOf(batch.out, run, row) };
  });
};

/**
 * The runs of one batch, or of the starts of one folder given latest first. Every line counts, since a start makes no
 * run that has one (a second line of a task and repeat is a run with another model or profile). A run without a line
 * counts once, as its latest start had it, and not when an earlier or later start has its line.
 */
export function summarize(...starts: BatchRecord[]): Summary {
  const all = starts.flatMap(outcomesOf);
  const keyOf = (one: Outcome) => JSON.stringify([one.host, one.run.task, one.run.n]);
  const seen = new Set(all.filter((one) => one.row).map(keyOf));
  const outcomes = all.filter((one) => {
    if (one.row) return true;
    if (seen.has(keyOf(one))) return false;
    seen.add(keyOf(one));
    return true;
  });
  const count = (result: Result) => outcomes.filter((one) => one.result === result).length;
  return {
    outcomes,
    total: outcomes.length,
    done: outcomes.length - count("none"),
    ok: count("ok"),
    ng: count("ng"),
    webarena: { ok: count("scored_ok"), ng: count("scored_ng"), unscored: count("unscored") },
    missing: starts.some(
      (batch) => batch.runs.some((run) => run.state === "done") && !existsSync(join(batch.out, "results.jsonl")),
    ),
  };
}
