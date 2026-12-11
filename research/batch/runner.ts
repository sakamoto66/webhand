/** One run in a pane, the panes of a batch, and the small guards around them. */

import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { jsonLines, quote } from "./shared.ts";
import { recordStarted } from "./started.ts";
import type { AgentAdapter, Deps, Job, Json, Options, PaneGuard, TaskSource } from "./types.ts";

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
  const busy = () => (untilExit ? !exited(pane, deps) : state === "working");
  // An abandoned session is the host starting over in a new one, so the run is not over while the host still works.
  const over = () => Boolean(watch.end) && (watch.end.status !== "abandoned" || !busy());
  while (!over() && deps.now() - started < TIMEOUT_MS) {
    await deps.sleep(POLL_MS);
    watch.end = ends();
    state = pollPane();
    watch.blocked ||= state === "blocked"; // A permission prompt or a question in text. Nothing answers it here.
  }
  if (watch.end) {
    watch.reason = "run_end";
    const limit = deps.now() + SETTLE_MS;
    while (busy() && deps.now() < limit) {
      await deps.sleep(POLL_MS);
      state = pollPane();
      watch.blocked ||= state === "blocked";
    }
  } else if (state === "blocked") watch.reason = "needs_input";
}

/** Stops a host that would go on working after its pane closes; harmless when it has already exited. */
async function interrupt(key: string, pane: string, guard: PaneGuard | null, deps: Deps) {
  try {
    deps.herdr(["pane", "send-keys", pane, key]);
    guard?.remove(pane);
    await deps.sleep(INTERRUPT_MS);
  } catch {
    guard?.remove(pane);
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
  guard: PaneGuard | null = null,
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
    // Before the launch, so that a batch that ends from here on has the pane listed. The guard sends its key once: one
    // that arrives before the pane's shell has started the command (or, when the batch alone is killed and `pane run`
    // lives on, before the command line itself) is lost, and the host then runs unguarded.
    guard?.add(pane);
    deps.herdr(["pane", "run", pane, command.map(quote).join(" ")]);
    launched = true;
    const ends = () => runEnds(job, task, home, options.out)[before] ?? null;
    await watchRun(watch, ends, pane, started, Boolean(adapter.interruptKey), deps);
  } catch (caught) {
    if (!watch.end) watch.reason = launched ? "herdr_error" : "launch_failed";
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    // Before the browser goes: a host still working would act on it.
    if (!launched) guard?.remove(pane);
    else if (adapter.interruptKey) {
      const from = deps.now();
      await interrupt(adapter.interruptKey, pane, guard, deps);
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

/** The arguments of a new tab in the workspace the batch is started from (else herdr's current one). */
const newTab = (label: string) => {
  const here = process.env.HERDR_WORKSPACE_ID;
  return ["tab", "create", ...(here ? ["--workspace", here] : []), "--label", label, ...inCheckout()];
};
const inCheckout = () => ["--cwd", process.cwd(), "--no-focus"];

/** Opens the machine's dashboard (research/progress.ts), which stays when the batch ends. */
export function openDashboard(registry: string, deps: Deps): void {
  const requestingPane = process.env.HERDR_PANE_ID;
  const split = (from: string, direction: string) =>
    paneId(deps.herdr(["pane", "split", from, "--direction", direction, ...inCheckout()]), "pane");
  const command = ["env", `WEBHAND_RESEARCH_BATCHES=${registry}`, "node", "research/progress.ts"];
  const run = (pane: string) => deps.herdr(["pane", "run", pane, command.map(quote).join(" ")]);
  if (requestingPane) {
    const created: string[] = [];
    try {
      const lower = split(requestingPane, "down");
      created.push(lower);
      const bottomRight = split(lower, "right");
      created.push(bottomRight);
      run(bottomRight);
    } catch (error) {
      for (const pane of created.reverse()) {
        try {
          deps.herdr(["pane", "close", pane]);
        } catch (cleanupError) {
          try {
            deps.out(
              `WARNING: could not close dashboard pane ${pane}: ${
                cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
              }`,
            );
          } catch {
            // Keep the original split/run error even if the warning cannot be written.
          }
        }
      }
      throw error;
    }
    return;
  }
  run(paneId(deps.herdr(newTab("dashboard")), "root_pane"));
}

/**
 * A new herdr tab for one batch, with one shell pane per parallel run; closing the last pane closes the tab. With one
 * run at a time there is also a spare pane, so that a new one can be split off when the run's pane is closed by hand.
 */
export function openPanes(count: number, label: string, deps: Deps) {
  const split = (from: string, direction: string) =>
    paneId(deps.herdr(["pane", "split", from, "--direction", direction, ...inCheckout()]), "pane");
  const root = paneId(deps.herdr(newTab(label)), "root_pane");
  const spare = count === 1 ? [root] : [];
  const slots = [count === 1 ? split(root, "down") : root];
  while (slots.length < count) slots.push(split(slots[slots.length - 1], "right"));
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
    for (const from of [...slots.filter((pane) => pane !== used), ...spare]) {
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
  return { slots, ensure, renew, closeSlots: () => [...slots, ...spare].forEach(close) };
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
