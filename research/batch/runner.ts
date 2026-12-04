/** One run in a pane, the panes of a batch, and the small guards around them. */

import { existsSync, mkdirSync } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";
import { jsonLines, quote } from "./shared.ts";
import { recordStarted } from "./started.ts";
import type { AgentAdapter, Deps, Job, Json, Options, TaskSource } from "./types.ts";

const TIMEOUT_MS = 20 * 60_000;
const SETTLE_MS = 60_000; // After run_end, how long the host may take to write its report (its tokens count too).
const POLL_MS = 5_000;
const INTERRUPT_MS = 2_000; // For the interrupt to reach the host's server before the pane closes.

/** The run_end lines of a run's logs; the task source knows where its host writes them. */
function runEnds(job: Job, task: TaskSource, home: string, out: string): Json[] {
  return task.logs(job, home, out).flatMap((log) =>
    jsonLines(log)
      .filter((line) => line.type === "run_end")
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

/** What has been seen of a run in its pane; kept when watching fails part way. */
interface Watch {
  session: string | null;
  end: Json;
  blocked: boolean;
  reason: string;
}

/** Whether the pane's shell has its terminal back: the command run in it has exited. */
function exited(pane: string, deps: Deps): boolean {
  const info = JSON.parse(deps.herdr(["pane", "process-info", "--pane", pane])).result.process_info;
  return info.foreground_process_group_id === info.shell_pid;
}

/**
 * Waits for run_end or the time limit, then for the host to settle. `untilExit` is for a host whose command exits by
 * itself when idle and whose agent_status does not say that it is working.
 */
async function watchRun(
  watch: Watch,
  ends: () => Json,
  pane: string,
  started: number,
  untilExit: boolean,
  deps: Deps,
): Promise<void> {
  const pollPane = () => {
    const paneInfo = JSON.parse(deps.herdr(["pane", "get", pane])).result.pane;
    const value = paneInfo.agent_session?.value;
    if (!watch.session && typeof value === "string" && value) watch.session = value;
    return paneInfo.agent_status as string;
  };
  let state = "";
  while (!watch.end && deps.now() - started < TIMEOUT_MS) {
    await deps.sleep(POLL_MS);
    watch.end = ends();
    state = pollPane();
    watch.blocked ||= state === "blocked"; // A permission prompt or a question in text. Nothing answers it here.
  }
  if (watch.end) {
    watch.reason = "run_end";
    const limit = deps.now() + SETTLE_MS;
    const busy = () => (untilExit ? !exited(pane, deps) : state === "working");
    while (busy() && deps.now() < limit) {
      await deps.sleep(POLL_MS);
      state = pollPane();
      watch.blocked ||= state === "blocked";
    }
  } else if (state === "blocked") watch.reason = "needs_input";
}

/**
 * `live` holds the panes whose host has not been sent the interrupt key. Whoever takes a pane out of it sends the key,
 * so a pane gets it once.
 *
 * While runs are in panes, a signal to the batch interrupts their hosts, which its end does not reach, and then ends
 * the batch. The keys go through detached herdr processes: closing the batch's pane kills the batch about half a second
 * later, before it has waited for one herdr reply per pane. SIGKILL cannot be caught.
 */
export function interruptOnSignal(key: string, live: Set<string>, deps: Deps): () => void {
  return deps.onSignals((signal) => {
    for (const pane of live) deps.herdrDetached(["pane", "send-keys", pane, key]);
    live.clear();
    // Nothing is written: the batch's terminal may be gone.
    deps.exit(128 + constants.signals[signal]);
  });
}

/** Stops a host that would go on working after its pane closes; harmless when it has already exited. */
async function interrupt(key: string, pane: string, live: Set<string>, deps: Deps) {
  if (!live.delete(pane)) return;
  try {
    deps.herdr(["pane", "send-keys", pane, key]);
    await deps.sleep(INTERRUPT_MS);
  } catch {
    deps.out(`WARNING: could not interrupt pane ${pane}; its host may still be working`);
  }
}

/** One run: starts the host session in the pane and waits for run_end or the time limit. The caller replaces the pane. */
export async function runTask(
  job: Job,
  task: TaskSource,
  home: string,
  pane: string,
  options: Options,
  adapter: AgentAdapter,
  deps: Deps,
  live: Set<string> = new Set(),
) {
  const watch: Watch = { session: adapter.createSession(), end: null, blocked: false, reason: "timeout" };
  const started = deps.now();
  let launched = false;
  let error: string | undefined;
  let interrupting = 0;
  let managedBrowser: Awaited<ReturnType<typeof startManagedBrowser>> | null = null;
  try {
    mkdirSync(home, { recursive: true });
    const env = adapter.buildEnv(job, home, options, task);
    // Awaited only when needed: the pane command is otherwise sent before the caller's next slot starts.
    if (needsManagedBrowser(deps)) managedBrowser = await startManagedBrowser(job, task, env, deps);
    const command = adapter.buildCommand(job, env, watch.session, options, task);
    // An earlier, interrupted run of a WebArena task leaves its log in the same folder.
    const before = runEnds(job, task, home, options.out).length;
    // Before the launch, so that a batch ended at any moment after it has left the session's id.
    if (adapter.marked && watch.session)
      recordStarted(options.out, { session_id: watch.session, task: job.task, home });
    deps.herdr(["pane", "run", pane, command.map(quote).join(" ")]);
    launched = true;
    if (adapter.interruptKey) live.add(pane);
    const ends = () => runEnds(job, task, home, options.out)[before] ?? null;
    await watchRun(watch, ends, pane, started, Boolean(adapter.interruptKey), deps);
  } catch (caught) {
    if (!watch.end) watch.reason = launched ? "herdr_error" : "launch_failed";
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    // Before the browser goes: a host still working would act on it.
    if (launched && adapter.interruptKey) {
      const from = deps.now();
      await interrupt(adapter.interruptKey, pane, live, deps);
      interrupting = deps.now() - from;
    }
    if (managedBrowser) await managedBrowser.stop();
  }
  const { session, end, blocked, reason } = watch;
  return {
    verified: end?.verified ?? null,
    status: end?.status ?? null,
    attempts: end?.attempts ?? null,
    duration_ms: deps.now() - started - interrupting,
    tokens: adapter.tokens(deps, session),
    // Null is unchecked, not none.
    ...(adapter.restarts ? { restarts: adapter.restarts(deps, session) } : {}),
    end_reason: reason,
    blocked,
    auto_answers: adapter.autoAnswers(home),
    session_id: session,
    log: end?.log ?? null,
    ...(error ? { error } : {}),
  };
}

const paneId = (reply: string, key: "pane" | "root_pane"): string => JSON.parse(reply).result[key].pane_id;

/**
 * A new herdr tab in the workspace the batch is started from (else herdr's current one): the progress board in its
 * first pane, and one shell pane per parallel run.
 */
export function openPanes(count: number, board: string[], deps: Deps) {
  const cwd = ["--cwd", process.cwd(), "--no-focus"];
  const here = process.env.HERDR_WORKSPACE_ID;
  const tab = ["tab", "create", ...(here ? ["--workspace", here] : []), "--label", "batch", ...cwd];
  const root = paneId(deps.herdr(tab), "root_pane");
  const split = (from: string, direction: string) =>
    paneId(deps.herdr(["pane", "split", from, "--direction", direction, ...cwd]), "pane");
  const slots = [split(root, "down")];
  while (slots.length < count) slots.push(split(slots[slots.length - 1], "right"));
  deps.herdr(["pane", "run", root, board.map(quote).join(" ")]);
  const close = (pane: string) => {
    try {
      deps.herdr(["pane", "close", pane]);
    } catch {
      deps.out(`WARNING: could not close pane ${pane}`);
    }
  };
  /** Whether herdr says the pane does not exist; another error is left to the run, which records it. */
  const gone = (pane: string) => {
    try {
      deps.herdr(["pane", "get", pane]);
      return false;
    } catch (caught) {
      return String(caught).includes("pane_not_found");
    }
  };
  /**
   * Before a run: a slot whose pane is gone (closed by hand) gets a new one, split from another pane of the tab. Throws
   * when none can be made, so that the runs still queued are not recorded as failed launches.
   */
  const ensure = (slot: number) => {
    const used = slots[slot];
    if (!gone(used)) return;
    for (const from of [...slots.filter((pane) => pane !== used), root]) {
      try {
        slots[slot] = split(from, "down");
        deps.out(`WARNING: pane ${used} is gone; the next run uses a new pane`);
        return;
      } catch {
        // That pane is gone too, or cannot be split.
      }
    }
    throw new Error(`Pane ${used} is gone and no new pane could be made. Stopped.`);
  };
  /** Ends the session in a slot: a new shell takes its place before its pane closes, so the layout stays. */
  const renew = (slot: number) => {
    const used = slots[slot];
    try {
      slots[slot] = split(used, "down");
    } catch {
      deps.out(`WARNING: could not replace pane ${used}`);
    }
    close(used);
  };
  return { slots, ensure, renew, closeSlots: () => slots.forEach(close) };
}

export function agentVersion(adapter: AgentAdapter, deps: Deps): string | null {
  try {
    return adapter.version(deps);
  } catch {
    return null; // The launch will record its own failure.
  }
}

/** HEAD, refused with uncommitted or untracked files: they change the conditions and the commit does not show them. */
export function cleanCommit(deps: Deps): string {
  const changed = deps.git("status", "--porcelain", "--untracked-files=normal");
  if (changed) throw new Error(`Commit, stash or ignore these files first:\n${changed}`);
  return deps.git("rev-parse", "HEAD");
}
