/** WebArena-Verified tasks: IDs from the dataset, scored by webarena.ts eval, not by a tasks/ verify(). */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Deps, Job, Json, TaskGuard, TaskSource } from "../types.ts";

const WEBARENA_ID = /^\d+$/;

interface WebArenaData {
  id: number;
}

/** `webarena/ID`, the selector and spec of a WebArena-Verified task. */
const webarenaSpec = (id: number) => `webarena/${id}`;

const idOf = (job: Job) => (job.data as WebArenaData).id;

function resetBookmarks(deps: Deps): void {
  const result = deps.resetWebArenaBookmarks?.();
  if (result && result.deleted > 0) {
    deps.out(`RESET_BOOKMARKS container=${result.container} deleted=${result.deleted}`);
  }
}

function runsOf(jobs: Job[], rows: Json[]): Json[] {
  const tasks = new Set(jobs.map((job) => job.task));
  return rows.filter((row) => tasks.has(row.task));
}

function guardOf(env: Record<string, string>, out: string): TaskGuard {
  const secrets = [env.WEBARENA_DATASET, env.WEBARENA_CONFIG].filter(Boolean) as string[];
  const otherRuns = [resolve("state"), join(homedir(), ".webhand", "state"), join(homedir(), ".webhand", "runs")];
  return {
    files: secrets,
    folders: [...otherRuns, out],
    commandFolders: otherRuns,
    commands: [
      { regex: "webarena-verified.*\\.json", glob: "webarena-verified*.json" },
      { regex: "eval_result\\.json", glob: "eval_result.json" },
    ],
  };
}

export const webarenaSource: TaskSource = {
  kind: "webarena",
  prefix: "webarena",
  label: "WebArena",
  repeatable: false,

  list: (deps) => deps.webarenaIds().map(String),
  parse(name, known) {
    if (!WEBARENA_ID.test(name) || !known.has(String(Number(name)))) {
      throw new Error(`Unknown WebArena task ID: ${name}`);
    }
    const id = Number(name);
    return { spec: webarenaSpec(id), task: `webarena_${id}`, kind: "webarena", data: { id } };
  },

  prompt: (job, out, skill) =>
    `${skill("webhand-webarena-research")} ${idOf(job)} (session: new) ` +
    `Pass --out-dir ${out} to start. Do not pass --eval.`,
  env: () => {
    const env: Record<string, string> = {};
    for (const name of ["WEBARENA_DATASET", "WEBARENA_CONFIG"]) {
      const value = process.env[name];
      if (value) env[name] = resolve(value);
    }
    return env;
  },
  logs: (job, _home, out) => [join(out, String(idOf(job)), "webhand.jsonl")],
  guard: (_job, env, out) => guardOf(env, out),

  beforeRun: (job, { parallel, serial, firstOfKind, others }, deps) => {
    // Concurrent runs cannot share the admin grid reset: it is made only while no WebArena run is under way in any
    // batch, before the batch's first WebArena run that finds it so, and before each serial or parallel=1 run.
    if (!firstOfKind && parallel > 1 && !serial) return undefined;
    if (others === 0) {
      resetBookmarks(deps);
      return true;
    }
    if (deps.resetWebArenaBookmarks) {
      deps.out(`WARNING: bookmarks not reset before ${job.task}: ${others} other WebArena run(s) are under way`);
    }
    return false;
  },
  afterAll(jobs, rows, out, deps) {
    const lines = [
      deps.webarena(["eval", "--output-dir", out, "--task-ids", jobs.map(idOf).join(",")]),
      deps.webarena(["report", "--output-dir", out]),
    ];
    if (process.env.WEBHAND_SCREENSHOTS === "1") lines.push(deps.webarena(["html", "--output-dir", out]));
    const runs = runsOf(jobs, rows);
    const ended = runs.filter((row) => row.end_reason === "run_end").length;
    return [...lines, `RUNS ${ended}/${runs.length} reached run_end`];
  },
  resultLine: (row) => `status=${row.status}`,
  serialAlias: (name, selected) => {
    if (!WEBARENA_ID.test(name)) return null;
    const spec = webarenaSpec(Number(name));
    return selected.has(spec) ? spec : null;
  },
};
