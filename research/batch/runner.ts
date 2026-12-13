/** One run through acpx, and the small guards around it. */

import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  acpxArgs,
  childEnv,
  EXIT,
  endsWithQuestion,
  KILL_GRACE_MS,
  LIMIT_S,
  readAcpxLog,
  runEnv,
  workspaceEnv,
} from "./acpx.ts";
import { jsonLines } from "./shared.ts";
import type { AcpxExit, AgentAdapter, Deps, Job, Json, Options, TaskSource } from "./types.ts";

/** The run_end lines of a run's logs; the task source knows where its host writes them. */
function runEnds(job: Job, task: TaskSource, home: string, out: string): Json[] {
  return task.logs(job, home, out).flatMap((log) =>
    jsonLines(log)
      .filter((line) => line?.type === "run_end")
      .map((line) => ({ ...line, log })),
  );
}

/** Whether the engine needs a CloakBrowser container and none is given. */
const needsManagedBrowser = (deps: Deps) =>
  process.env.WEBHAND_ENGINE === "docker:cloakbrowser" &&
  !process.env.WEBHAND_CLOAKBROWSER_URL &&
  Boolean(deps.startCloakBrowser);

/** Starts a CloakBrowser container for this run and sets its URLs in env. */
async function startManagedBrowser(job: Job, task: TaskSource, env: Record<string, string>, deps: Deps) {
  const fixtureDirs = (process.env.WEBHAND_RESEARCH_BASE_URL ? [] : (task.fixtures?.(job) ?? []))
    .filter((dir) => existsSync(resolve(dir)))
    .map((dir) => ({ hostPath: resolve(dir), mountPath: dir }));
  // biome-ignore lint/style/noNonNullAssertion: needsManagedBrowser checked it.
  const browser = await deps.startCloakBrowser!(fixtureDirs.length > 0 ? { fixtureDirs } : undefined);
  env.WEBHAND_CLOAKBROWSER_URL = browser.url;
  if (browser.fixtureBaseUrl) env.WEBHAND_RESEARCH_BASE_URL = browser.fixtureBaseUrl;
  return browser;
}

/** Why a run with no run_end stopped, from how acpx ended and what the host said last. */
function whyStopped(code: number | null, killed: boolean, ended: boolean, asked: boolean, error?: string): string {
  if (ended) return "run_end";
  if (error) return "launch_failed";
  if (killed || code === EXIT.timeout) return "timeout";
  if (code === EXIT.interrupted) return "interrupted";
  if (code === EXIT.denied) return "permission_denied";
  if (code !== EXIT.ok) return "acpx_error";
  return asked ? "needs_input" : "no_run_end";
}

/** The web server of a run whose prompt names a start URL; null when the run needs none of its own. */
export async function leaseWeb(job: Job, task: TaskSource, deps: Deps) {
  if (!task.workspace?.(job)?.web || needsManagedBrowser(deps)) return null;
  if (process.env.WEBHAND_RESEARCH_BASE_URL || process.env.WEBHAND_RESEARCH_WEB === "0") return null;
  return deps.researchWeb();
}

/** One run: starts the host through acpx in a working directory of its own and waits for it to exit. */
export async function runTask(
  job: Job,
  task: TaskSource,
  home: string,
  acpxLog: string,
  options: Options,
  adapter: AgentAdapter,
  deps: Deps,
  web: Awaited<ReturnType<typeof leaseWeb>> = null,
) {
  const started = deps.now();
  let managedBrowser: Awaited<ReturnType<typeof startManagedBrowser>> | null = null;
  let error: string | undefined;
  let exit: AcpxExit = { code: null, killed: false };
  let before = 0;
  let dir: ReturnType<Deps["runDir"]> | null = null;
  let prompt: string | null = null;
  try {
    mkdirSync(home, { recursive: true });
    mkdirSync(dirname(acpxLog), { recursive: true });
    const run = runEnv(job, home, options, task);
    // Awaited only when needed: the browser is only started for the run that uses it.
    if (needsManagedBrowser(deps)) managedBrowser = await startManagedBrowser(job, task, run, deps);
    const workspace = task.workspace?.(job);
    // The run's own `webhand` reads the pages where the prompt says they are.
    const base = web?.base ?? process.env.WEBHAND_RESEARCH_BASE_URL;
    if (workspace && base && !run.WEBHAND_RESEARCH_BASE_URL) run.WEBHAND_RESEARCH_BASE_URL = base;
    const launch = adapter.launch(deps);
    const guard = task.guard?.(job, run, options.out);
    const settings = adapter.settings?.(run, guard, options.full) ?? null;
    dir = deps.runDir(settings, guard ? (adapter.guardFiles?.(guard) ?? []) : [], workspace);
    const guardEnv = {
      ...(guard ? (adapter.guardEnv?.(dir.dir) ?? {}) : {}),
      ...(adapter.hostEnv ? await adapter.hostEnv(dir.dir, Boolean(guard), deps) : {}),
    };
    prompt = task.prompt(job, options.out, adapter.skill, run);
    // An earlier, interrupted run of a WebArena task leaves its log in the same folder.
    before = runEnds(job, task, home, options.out).length;
    exit = await deps.acpx(acpxArgs(launch.args, options.model, prompt, dir.dir), {
      cwd: dir.dir,
      env: childEnv(process.env, { ...run, ...guardEnv, ...(workspace ? workspaceEnv(dir.dir) : {}) }),
      log: acpxLog,
      limitMs: LIMIT_S * 1000 + KILL_GRACE_MS,
    });
    error = exit.error;
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    // Before the browser goes: a host still working would act on it.
    dir?.remove();
    if (managedBrowser) await managedBrowser.stop();
    await web?.release();
  }
  const end = runEnds(job, task, home, options.out)[before] ?? null;
  const said = readAcpxLog(acpxLog);
  const asked = said.stopReason === "end_turn" && endsWithQuestion(said.lastText);
  const reason = whyStopped(exit.code, exit.killed, Boolean(end), asked, error);
  const answered = task.afterRun?.(job, options.out, exit.said ?? said.lastText) ?? {};
  return {
    ...answered,
    verified: end?.verified ?? null,
    status: end?.status ?? null,
    attempts: end?.attempts ?? null,
    duration_ms: deps.now() - started,
    prompt,
    end_reason: reason,
    exit_code: exit.code,
    stop_reason: said.stopReason,
    usage: said.usage,
    acp_session_id: said.sessionId,
    acpx_log: existsSync(acpxLog) ? acpxLog : null,
    log: end?.log ?? null,
    ...(said.error ? { acpx_error: said.error } : {}),
    ...(error ? { error } : {}),
  };
}

/** HEAD, refused with uncommitted or untracked files: they change the conditions and the commit does not show them. */
export function cleanCommit(deps: Deps): string {
  const changed = deps.git("status", "--porcelain", "--untracked-files=normal");
  if (changed) throw new Error(`Commit, stash or ignore these files first:\n${changed}`);
  return deps.git("rev-parse", "HEAD");
}
