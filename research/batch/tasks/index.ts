/** The task sources, the selectors they accept, and the jobs one batch will run. */

import type { Deps, Job, TaskSource } from "../types.ts";
import { researchSource } from "./research.ts";
import { webarenaSource } from "./webarena.ts";

/** The sources, in the order the batch reports them; WebArena stays first as before. */
export const TASK_SOURCES: readonly TaskSource[] = [webarenaSource, researchSource];

const kinds = TASK_SOURCES.map((source) => source.kind);
const prefixes = TASK_SOURCES.flatMap((source) => (source.prefix ? [source.prefix] : []));
if (new Set(kinds).size !== kinds.length) throw new Error("Task sources must have unique kinds");
if (new Set(prefixes).size !== prefixes.length) throw new Error("Task sources must have unique prefixes");
if (TASK_SOURCES.filter((source) => source.prefix === null).length !== 1) {
  throw new Error("Exactly one task source must handle bare names");
}

const namespaces = new Map(TASK_SOURCES.flatMap((source) => (source.prefix ? [[source.prefix, source] as const] : [])));
const bare = TASK_SOURCES.find((source) => source.prefix === null);

export function sourceFor(kind: string): TaskSource {
  const source = TASK_SOURCES.find((one) => one.kind === kind);
  if (!source) throw new Error(`Unknown task kind: ${kind}`);
  return source;
}

/**
 * One run per selector: bare names are tasks/ tasks, KIND/NAME is another verifier.
 * Throws on an unknown task, an unknown kind, or a duplicate.
 */
export function parseJobs(specs: string[], deps: Deps): Job[] {
  if (!bare) throw new Error("No task source handles bare task names");
  const known = new Map<TaskSource, Set<string>>();
  const jobs = specs.map((spec) => {
    const slash = spec.indexOf("/");
    const kind = slash < 0 ? null : spec.slice(0, slash);
    const source = kind === null ? bare : namespaces.get(kind);
    if (!source) {
      throw new Error(`Unknown task kind: ${kind} (the kinds are: ${[...namespaces.keys()].join(", ")})`);
    }
    let names = known.get(source);
    if (!names) {
      names = new Set(source.list(deps));
      known.set(source, names);
    }
    return source.parse(kind === null ? spec : spec.slice(slash + 1), names, deps);
  });
  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.spec)) throw new Error(`${job.spec} is listed twice`);
    seen.add(job.spec);
  }
  // A tasks/ name such as webarena_0 would share a row with webarena/0; refuse the collision.
  const tasks = new Map<string, string>();
  for (const job of jobs) {
    const other = tasks.get(job.task);
    if (other) throw new Error(`${other} and ${job.spec} name the same run (${job.task})`);
    tasks.set(job.task, job.spec);
  }
  return jobs;
}

/** The selected spec a --serial name means, including a bare WebArena ID used before webarena/ID. */
export function resolveSerial(name: string, selected: ReadonlySet<string>): string | null {
  if (selected.has(name)) return name;
  for (const source of TASK_SOURCES) {
    const spec = source.serialAlias?.(name, selected);
    if (spec) return spec;
  }
  return null;
}
