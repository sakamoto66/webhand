/** The batch command line: validates the options, resumes a DIR, and works through the runs. */

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AGENT_CHOICES, agentFor } from "./agents/index.ts";
import { defaults } from "./deps.ts";
import { agentVersion, cleanCommit, openPanes, runTask } from "./runner.ts";
import { jsonLines } from "./shared.ts";
import { parseJobs, resolveSerial, sourceFor, TASK_SOURCES } from "./tasks/index.ts";
import type { Deps, Job, Json } from "./types.ts";

const USAGE =
  `usage: node research/batch.ts [--tasks A,B,webarena/0] [--webarena 0,11] (give one or both) [--model MODEL] --out DIR ` +
  `[--agent ${AGENT_CHOICES.join("|")}] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full]`;

const split = (text: string | undefined) => (text ?? "").split(",").filter(Boolean);

export async function batch(argv: string[], deps: Deps = defaults): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      tasks: { type: "string" },
      webarena: { type: "string" },
      agent: { type: "string" },
      repeat: { type: "string", default: "1" },
      parallel: { type: "string", default: "3" },
      serial: { type: "string" },
      model: { type: "string" },
      out: { type: "string" },
      full: { type: "boolean", default: false },
    },
  });
  const { full } = values;
  const adapter = agentFor(values.agent ?? deps.defaultAgent());
  if (!adapter) throw new Error(USAGE);
  const agent = adapter.name;
  // Snapshot when verification starts, so the children use the model the parent has selected right now.
  const model = values.model ?? (agent === "opencode" ? deps.parentModel() : adapter.defaultModel);
  const repeat = Number(values.repeat);
  const parallel = Number(values.parallel);
  const positive = (n: number) => Number.isInteger(n) && n >= 1;
  const given = [values.tasks, values.webarena].filter(Boolean).length;
  // An agent with a default model needs one; opencode omits it unless the caller names one.
  const needsModel = adapter.defaultModel !== null;
  if (given === 0 || !values.out || !positive(repeat) || !positive(parallel) || (needsModel && !model))
    throw new Error(USAGE);
  const specs = [...split(values.tasks), ...split(values.webarena).map((id) => `webarena/${id}`)];
  if (specs.length === 0) throw new Error(USAGE);
  const all = parseJobs(specs, deps);
  // A source that holds one run per output folder cannot be repeated; the batch refuses before writing anything.
  const once = all.find((job) => !sourceFor(job.kind).repeatable);
  if (once && repeat !== 1) {
    throw new Error(
      `--repeat is not for ${sourceFor(once.kind).label} tasks: a task's output folder holds one run. Use another --out.`,
    );
  }
  const selected = new Set(all.map((job) => job.spec));
  const serial = new Set<string>();
  const stray: string[] = [];
  for (const name of split(values.serial)) {
    // A bare ID meant a WebArena task before webarena/ID; a source resolves that compatibility alias.
    const spec = resolveSerial(name, selected);
    if (spec) serial.add(spec);
    else stray.push(name);
  }
  if (stray.length > 0) throw new Error(`--serial names a task that is not run: ${stray.join(", ")}`);
  const out = resolve(values.out);
  const results = join(out, "results.jsonl");
  if (!relative(process.cwd(), out).startsWith("..")) {
    try {
      deps.git("check-ignore", "-q", results);
    } catch {
      throw new Error("--out must be outside the repository or ignored by git");
    }
  }
  const commit = cleanCommit(deps);
  const existing = jsonLines(results);
  const other = existing.find((row) => row.commit !== commit);
  if (other) throw new Error(`${results} has a run of commit ${other.commit}, not HEAD ${commit}. Use a new --out.`);
  const otherAgent = existing.find((row) => (row.agent ?? "claude") !== agent);
  if (otherAgent) {
    throw new Error(`${results} has a run of agent ${otherAgent.agent ?? "claude"}, not ${agent}. Use a new --out.`);
  }
  deps.herdr(["pane", "list"]); // Stops here, with nothing recorded, when herdr is not available.
  mkdirSync(out, { recursive: true });
  const profile = adapter.profile(full);
  const rows: Json[] = [];
  const queued: { job: Job; key: Json }[] = [];
  const later: typeof queued = [];
  for (let n = 1; n <= repeat; n++) {
    for (const job of all) {
      const key = { agent, task: job.task, n, profile, model };
      const row = existing.find((one) =>
        Object.entries(key).every(([k, v]) => (k === "agent" ? (one.agent ?? "claude") : one[k]) === v),
      );
      if (row) rows.push(row);
      else (serial.has(job.spec) ? later : queued).push({ job, key });
    }
  }
  const pending = [...queued, ...later];
  const jobsByKind = new Map(
    TASK_SOURCES.map((source) => [source.kind, all.filter((job) => job.kind === source.kind)]),
  );
  if (pending.length > 0) {
    for (const source of TASK_SOURCES) {
      const jobs = jobsByKind.get(source.kind) ?? [];
      if (jobs.length > 0) source.beforeAll?.(jobs, deps);
    }
    const firstOfKind = new Set<string>();
    const since = new Date(deps.now()).toISOString();
    const names = pending.map(({ job }) => job.task).join(",");
    const board = ["node", "research/progress.ts", "--tasks", names, "--since", since, "--dir", out];
    const panes = openPanes(Math.min(parallel, pending.length), board, deps);
    let failure: unknown = null;
    /** Takes the next run until the queue is empty, or until any slot has stopped the batch. */
    const work = async (queue: typeof queued, slot: number) => {
      while (!failure && queue.length > 0) {
        const { job, key } = queue.shift() as (typeof queued)[number];
        try {
          const source = sourceFor(job.kind);
          const first = !firstOfKind.has(job.kind);
          firstOfKind.add(job.kind);
          source.beforeRun?.(job, { parallel, serial: queue === later, firstOfKind: first }, deps);
          // A new home for every run, so a log left by an interrupted run is never taken for this one.
          const home = join(out, "homes", `${job.task}-${key.n}-${randomUUID().slice(0, 8)}`);
          if (cleanCommit(deps) !== commit) throw new Error(`HEAD moved from ${commit} during the batch. Stopped.`);
          deps.out(`RUN ${job.task} #${key.n} (${profile})`);
          const version = agentVersion(adapter, deps);
          const versions = {
            agent_version: version,
            ...(agent === "claude" ? { claude_version: version } : {}),
            ...(agent === "opencode" ? { opencode_version: version } : {}),
            batch_node_version: process.version,
          };
          const run = await runTask(job, source, home, panes.slots[slot], { model, full, out }, adapter, deps);
          const row = { ...key, commit, ...versions, serial: queue === later, ...run };
          appendFileSync(results, `${JSON.stringify(row)}\n`);
          deps.out(
            `  ${job.task} #${key.n} ${source.resultLine(row)} end_reason=${row.end_reason} blocked=${row.blocked}`,
          );
          rows.push(row);
          panes.renew(slot);
        } catch (caught) {
          failure = caught;
        }
      }
    };
    await Promise.all(panes.slots.map((_, slot) => work(queued, slot)));
    await work(later, 0);
    panes.closeSlots();
    if (failure) throw failure;
  }
  for (const source of TASK_SOURCES) {
    const jobs = jobsByKind.get(source.kind) ?? [];
    if (jobs.length === 0) continue;
    // WebArena's scores are its own eval, not tasks/' verify().
    for (const line of source.afterAll?.(jobs, rows, out, deps) ?? []) deps.out(line);
  }
  const total = (key: string) => rows.reduce((sum, row) => sum + (row.tokens?.[key] ?? 0), 0);
  deps.out(`TOKENS ${adapter.tokenKeys.map((key) => `${key}=${total(key)}`).join(" ")}`);
  const missing = rows.filter((row) => !row.tokens).length;
  if (missing > 0) deps.out(`TOKENS missing for ${missing} run(s)`);
}
