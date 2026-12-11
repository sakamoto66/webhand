/** Bare task names: the files in tasks/, verified independently by their verify(). */

import { join } from "node:path";
import { listTasks } from "../../tasks.ts";
import { multiSessionLines, readSessions, runCleanLines, runCleanOf, taskVerifiedOf } from "../sessions.ts";
import { list } from "../shared.ts";
import type { Job, Json, TaskSource } from "../types.ts";

const TASK_NAME = /^[\p{L}\p{N}_-]+$/u;

function runsOf(jobs: Job[], rows: Json[]): Json[] {
  const tasks = new Set(jobs.map((job) => job.task));
  return rows.filter((row) => tasks.has(row.task));
}

export const researchSource: TaskSource = {
  kind: "research",
  prefix: null,
  label: "research",
  repeatable: true,

  list: () => listTasks(),
  parse(name, known) {
    if (!TASK_NAME.test(name) || !known.has(name)) {
      throw new Error(`Unknown task: ${name} (run from the repository root)`);
    }
    return { spec: name, task: name, kind: "research", data: {} };
  },

  prompt: (job, _out, skill) => `${skill("webhand-research")} ${job.task} (session: new)`,
  env: () => ({}),
  logs: (job, home) => list(join(home, "runs")).map((stamp) => join(home, "runs", stamp, `${job.task}.jsonl`)),
  sessions: (job, home) => readSessions(home, job.task),
  fixtures: () => ["tasks/fixtures", "research/sites"],

  afterAll(jobs, rows) {
    const runs = runsOf(jobs, rows);
    const passed = runs.filter((row) => taskVerifiedOf(row) === true).length;
    const share = Math.round((100 * passed) / runs.length);
    return [`VERIFIED ${passed}/${runs.length} (${share}%)`, ...runCleanLines(runs), ...multiSessionLines(runs)];
  },
  failed: (row) => taskVerifiedOf(row) !== true,
  resultLine: (row) =>
    `verified=${row.verified} task_verified=${taskVerifiedOf(row)} run_clean=${runCleanOf(row)} status=${row.status}`,
};
