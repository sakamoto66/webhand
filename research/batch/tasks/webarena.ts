/** WebArena-Verified tasks: IDs from the dataset, scored by webarena.ts eval, not by a tasks/ verify(). */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { scoreFailed } from "../../progress/board.ts";
import { webarenaDir } from "../summary.ts";
import type { Deps, Job, Json, TaskGuard, TaskSource } from "../types.ts";

const WEBARENA_ID = /^\d+$/;

interface WebArenaData {
  id: number;
}

/** `webarena/ID`, the selector and spec of a WebArena-Verified task. */
const webarenaSpec = (id: number) => `webarena/${id}`;

const idOf = (job: Job) => (job.data as WebArenaData).id;

function resetBookmarks(deps: Deps): void {
  if (!deps.resetWebArenaBookmarks) return;
  const result = deps.resetWebArenaBookmarks();
  if (!result) {
    deps.out("WARNING: could not reset Magento ui_bookmark (container missing or docker exec failed); continuing");
    return;
  }
  if (result.deleted > 0) {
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

  mustRunExclusively: (job, deps) => Boolean(deps.webarenaTaskSites?.(idOf(job)).includes("shopping_admin")),
  beforeAll(jobs, deps) {
    const hasShoppingAdmin = deps.webarenaTaskSites
      ? jobs.some((job) => deps.webarenaTaskSites?.(idOf(job)).includes("shopping_admin"))
      : true;
    if (hasShoppingAdmin) resetBookmarks(deps);
  },
  beforeRun(job, { parallel, serial, exclusive, firstOfKind, resetSerial }, deps) {
    if (serial && resetSerial && deps.resetWebArenaSite) {
      for (const site of deps.webarenaTaskSites?.(idOf(job)) ?? []) {
        deps.resetWebArenaSite(site);
        deps.out(`RESET_SITE site=${site}`);
      }
    }
    const sites = deps.webarenaTaskSites?.(idOf(job));
    const hasShoppingAdmin = sites ? sites.includes("shopping_admin") : true;
    // Concurrent runs cannot share the admin grid reset; serial, exclusive, and parallel=1 runs can.
    if (hasShoppingAdmin && !firstOfKind && (parallel === 1 || serial || exclusive)) resetBookmarks(deps);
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
  evalSome(jobs, out, deps) {
    deps.webarena(["eval", "--output-dir", out, "--task-ids", jobs.map(idOf).join(",")]);
  },
  failed: (row, out) => scoreFailed(webarenaDir(out, row.task)),
  resultLine: (row) => `status=${row.status}`,
  serialAlias: (name, selected) => {
    if (!WEBARENA_ID.test(name)) return null;
    const spec = webarenaSpec(Number(name));
    return selected.has(spec) ? spec : null;
  },
};
