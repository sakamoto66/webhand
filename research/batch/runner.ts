/** One run in a pane, the panes of a batch, and the small guards around them. */

import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { jsonLines, quote } from "./shared.ts";
import type { AgentAdapter, Deps, Job, Json, Options, TaskSource } from "./types.ts";

const TIMEOUT_MS = 20 * 60_000;
const SETTLE_MS = 60_000; // After run_end, how long the host may take to write its report (its tokens count too).
const POLL_MS = 5_000;

/** The run_end lines of a run's logs; the task source knows where its host writes them. */
function runEnds(job: Job, task: TaskSource, home: string, out: string): Json[] {
  return task.logs(job, home, out).flatMap((log) =>
    jsonLines(log)
      .filter((line) => line.type === "run_end")
      .map((line) => ({ ...line, log })),
  );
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
) {
  let session: string | null = adapter.createSession();
  const started = deps.now();
  let launched = false;
  let end: Json = null;
  let blocked = false;
  let reason = "timeout";
  let error: string | undefined;
  let managedBrowser: { url: string; fixtureBaseUrl?: string; stop(): Promise<void> } | null = null;
  try {
    mkdirSync(home, { recursive: true });
    const env = adapter.buildEnv(job, home, options, task);
    if (
      process.env.WEBHAND_ENGINE === "docker:cloakbrowser" &&
      !process.env.WEBHAND_CLOAKBROWSER_URL &&
      deps.startCloakBrowser
    ) {
      const fixtureDirs = (process.env.WEBHAND_RESEARCH_BASE_URL ? [] : (task.fixtures?.(job) ?? []))
        .filter((dir) => existsSync(resolve(dir)))
        .map((dir) => ({ hostPath: resolve(dir), mountPath: dir }));
      managedBrowser = await deps.startCloakBrowser(fixtureDirs.length > 0 ? { fixtureDirs } : undefined);
      env.WEBHAND_CLOAKBROWSER_URL = managedBrowser.url;
      if (managedBrowser.fixtureBaseUrl) env.WEBHAND_RESEARCH_BASE_URL = managedBrowser.fixtureBaseUrl;
    }
    const command = adapter.buildCommand(job, env, session, options, task);
    // An earlier, interrupted run of a WebArena task leaves its log in the same folder.
    const before = runEnds(job, task, home, options.out).length;
    deps.herdr(["pane", "run", pane, command.map(quote).join(" ")]);
    launched = true;
    const pollPane = () => {
      const paneInfo = JSON.parse(deps.herdr(["pane", "get", pane])).result.pane;
      const value = paneInfo.agent_session?.value;
      if (!session && typeof value === "string" && value) session = value;
      return paneInfo.agent_status as string;
    };
    let state = "";
    while (!end && deps.now() - started < TIMEOUT_MS) {
      await deps.sleep(POLL_MS);
      end = runEnds(job, task, home, options.out)[before] ?? null;
      state = pollPane();
      blocked ||= state === "blocked"; // A permission prompt or a question in text. Nothing answers it here.
    }
    if (end) {
      reason = "run_end";
      const limit = deps.now() + SETTLE_MS;
      while (state === "working" && deps.now() < limit) {
        await deps.sleep(POLL_MS);
        state = pollPane();
        blocked ||= state === "blocked";
      }
    } else if (state === "blocked") reason = "needs_input";
  } catch (caught) {
    if (!end) reason = launched ? "herdr_error" : "launch_failed";
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (managedBrowser) await managedBrowser.stop();
  }
  return {
    verified: end?.verified ?? null,
    status: end?.status ?? null,
    attempts: end?.attempts ?? null,
    duration_ms: deps.now() - started,
    tokens: adapter.tokens(deps, session),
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
  return { slots, renew, closeSlots: () => slots.forEach(close) };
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
