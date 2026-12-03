import { resolve } from "node:path";
import * as agent from "../agent/index.ts";
import { Budget } from "../agent/index.ts";
import type { Args } from "../args.ts";
import { formatViewport } from "../browser/index.ts";
import { describeError, quote } from "../core/format.ts";
import { gitState, maskUrls, pageEvent, Recorder, safeUrl } from "../core/metrics.ts";
import type { Plan, Value } from "../core/types.ts";
import { browserUrl } from "../engines/chrome.ts";
import { hostName } from "../engines/index.ts";
import { type HarState, startHarRecorder, stopHarRecorder } from "../har/session.ts";
import type { Driver } from "../ipc/remote.ts";
import { describePlan, headline } from "../output.ts";
import { planText } from "../policies/base.ts";
import * as batch from "../storage/batch.ts";
import * as runbook from "../storage/runbook/index.ts";
import { autoPrune } from "../storage/runs.ts";
import * as session from "../storage/session.ts";
import { CliExit, deps, FAILED, getContext, named, OK, print } from "./context.ts";
import { type HostPlan, hostPlanOptions, parseHostPlan } from "./host-plan.ts";
import {
  allowControlOption,
  autonomyOptions,
  collectOption,
  compareOption,
  engineOption,
  fileOption,
  idOption,
  moreOption,
  valueOption,
  viewOptions,
} from "./options.ts";
import { commandRun } from "./run.ts";
import { openLogs } from "./runs.ts";
import { attach, browserView, defaultLog } from "./shared.ts";
import { exploreRule, planStart, resolveTarget, type StartSessionOptions, type StartTarget } from "./start-plan.ts";
import type { CommandDef } from "./types.ts";

const DEFAULT_ATTEMPTS = 3;

/** The session state `start` saves: the browser's, the run's limits, and what Claude and the service taught it. */
function initialState(
  args: StartSessionOptions,
  target: StartTarget,
  planned: { plan: Plan; url: string },
  chromeState: session.State,
  harState: HarState | null,
): session.State {
  const { book, service, serviceName, chrome } = target;
  const hooks = getContext().hooks;
  const task = hooks.task ?? null;
  const saved = runbook.view(runbook.serviceView(service), book);
  const claudeView = { focus: args.focus, skip: args.skip, read: args.read };
  return {
    ...chromeState,
    view_saved: saved,
    view_claude: claudeView,
    view: runbook.view(saved, claudeView),
    task,
    start_url: browserUrl(planned.url, chrome),
    ...(args.download_dir ? { download_dir: resolve(args.download_dir) } : {}),
    ...(harState ? { har: harState } : {}),
    ...(hooks.meta ? { meta: hooks.meta } : {}),
    ...(args.read_only ? { read_only: { allow: args.allow_control } } : {}),
    ...(args.explore ? { explore: exploreRule(args) } : {}),
    ...(!args.explore && service?.allowed_domains?.length ? { allowed_domains: service.allowed_domains } : {}),
    ...(target.batchRow
      ? { batch: { id: target.batchRow.state.id, row: target.batchRow.row, total: target.batchRow.total } }
      : {}),
    plan: planned.plan,
    runbook: book ? { name: book.name, status: book.status, digest: book.digest, scope: book.scope } : null,
    service: serviceName,
    history: [],
    decisions: 0,
    attempt_decisions: 0,
    // Until run or act does something in it, replan keeps this attempt.
    attempt_unused: true,
    outcome: null,
    outcomes: [],
    max_attempts: args.max_attempts,
    max_actions: args.max_actions,
    max_decisions: args.max_decisions,
    started: Date.now() / 1000,
    log: hooks.log ?? defaultLog(task || "adhoc"),
  };
}

/**
 * Opens the start page (restoring the saved login first), observes it, and records the start in the log. A failed
 * start is a run too: it keeps why it failed, and the browser is stopped. Returns the sites whose localStorage a
 * saved login could not restore.
 */
async function openStartPage(
  args: StartSessionOptions,
  target: StartTarget,
  planned: { plan: Plan; goal: string; values: Value[] },
  chromeState: session.State,
  state: session.State,
): Promise<string[]> {
  const { book, serviceName, profile, chrome, engine, login } = target;
  const { plan, goal, values } = planned;
  const recorder = new Recorder(state.log);
  let browser: Driver | null = null;
  let skipped: string[] = [];
  // allowed_domains and --allow-domain apply from the first page: the browser takes them before anything is opened.
  const opening = { ...chromeState, allowed_domains: state.allowed_domains, explore: state.explore };
  try {
    if (login) {
      browser = await attach(opening, null, browserView(state), state.log);
      skipped = await browser.restore(login.state, state.start_url);
    } else {
      browser = await attach(opening, state.start_url, browserView(state), state.log);
    }
    state.page = await browser.observe();
    recorder.event("run_start", {
      task: state.task,
      goal,
      chrome: browser.version,
      chrome_host: chrome,
      ...(engine.id !== "chrome" ? { engine: engine.id } : {}),
      session: profile ? "profile" : "new",
      ...(args.auth ? { auth: args.auth } : {}),
      ...(state.har ? { har: true } : {}),
      git: gitState(),
      runbook: state.runbook,
      service: serviceName,
      view: state.view,
      viewport: formatViewport(target.viewport),
      max_attempts: args.max_attempts,
      started_at: new Date().toISOString(),
    });
    recorder.event("plan", {
      attempt: 1,
      steps: planText(plan),
      values: values.map((v) => v.label),
      ...(plan.files ? { files: plan.files.map((f) => f.label) } : {}),
      view: state.view,
      ...(plan.compare ? { compare: plan.compare } : {}),
      ...(plan.collect ? { collect: plan.collect } : {}),
      ...(plan.more ? { more: plan.more } : {}),
      ...(args.read_only ? { read_only: { allow: args.allow_control } } : {}),
      ...(state.explore ? { explore: state.explore } : {}),
      source: book && !args.step.length ? "runbook" : "claude",
    });
    if (args.host_plan) recorder.event("host_plan", { attempt: 1, ...args.host_plan });
    recorder.event("page", pageEvent(state.page, 1));
    await agent.checkPage(browser, recorder, "start", 1, state.page.url);
    await agent.captureScreenshot(browser, recorder, 0, 1, "start", state.page.url);
  } catch (error) {
    recorder.event("start_failed", {
      error: maskUrls(describeError(error).split("\n")[0]),
      url: safeUrl(state.start_url),
      chrome_host: chrome,
      ...(engine.id !== "chrome" ? { engine: engine.id } : {}),
      session: profile ? "profile" : "new",
      started_at: new Date().toISOString(),
    });
    if (state.har) await stopHarRecorder(state.har);
    await session.stopChrome(chromeState);
    throw error;
  } finally {
    await browser?.close();
    recorder.close();
  }
  return skipped;
}

/** What `start` tells the person once the page is open. */
function printStarted(args: Args, target: StartTarget, plan: Plan, state: session.State, skipped: string[]): void {
  const { engine } = target;
  if (engine.notes?.start) print(`NOTE: ${engine.notes.start}`);
  if (args.auth) {
    print(`SIGNED IN with saved login ${args.auth}. Pages opened signed in are sent to Jev`);
    if (engine.notes?.auth) print(`NOTE: ${engine.notes.auth}`);
    if (skipped.length) print(`NOTE: localStorage of other sites was not restored: ${skipped.join(", ")}`);
  }
  if (!args.run) {
    print(
      `${describePlan(plan, state.view)}\nSESSION: ${args.session} (${hostName(engine.id)})\n${headline(state.page)}`,
    );
  }
  if (state.read_only) {
    const allow: string[] = state.read_only.allow;
    print(
      `READ-ONLY: actions that submit a non-GET form, attach a file, or press a button outside any form are refused${allow.length ? ` (allowed buttons: ${allow.map((a) => quote(a)).join(", ")})` : ""}. Nothing else is guaranteed`,
    );
  }
  if (state.explore) {
    print(
      `EXPLORING: requests to hosts other than ${state.explore.allow.join(", ")} are refused while a webhand command is running; not between commands, nor for WebSocket connections or redirects followed by a worker an earlier command started. At most ${state.explore.max_total} actions in all. Anomalies are candidates, not verdicts: after each run or act, webhand findings`,
    );
  }
  if (state.allowed_domains?.length) {
    // A served engine's daemon keeps watching between commands; Chrome is watched only while a command is connected.
    const when = engine.serve
      ? "until finish, between commands too"
      : "while a webhand command is running; not between commands";
    print(
      `ALLOWED DOMAINS: ${state.allowed_domains.join(", ")} (page navigations outside this list are refused ${when})`,
    );
  }
  if (state.har) {
    print(`HAR: recording to ${state.har.path} (contains cookies and page traffic; do not commit)`);
  }
  if (state.batch) {
    print(`BATCH: ${state.batch.id} row ${state.batch.row}/${state.batch.total}`);
  }
  if (!args.run) print("NEXT: webhand run");
}

/** Shared session bootstrap used by `start` and `query`. */
export async function startSession(args: StartSessionOptions): Promise<{
  target: StartTarget;
  planned: { plan: Plan; goal: string; url: string; values: Value[] };
  state: session.State;
  skipped: string[];
}> {
  if (session.load()) {
    throw new CliExit(named("A session is active. Run: webhand finish --status abandoned, or start another with --id"));
  }
  const target = resolveTarget(args);
  const planned = planStart(args, target);
  const chromeState = await deps.startChrome({
    headed: args.headed,
    profile: target.profile,
    engine: target.engine.id,
    viewport: target.viewport,
  });
  let harState: HarState | null = null;
  try {
    await getContext().hooks.beforeStart?.(chromeState);
    if (args.har) {
      harState = await startHarRecorder(chromeState.port, resolve(args.har));
    }
  } catch (error) {
    if (harState) await stopHarRecorder(harState);
    await session.stopChrome(chromeState);
    throw error;
  }
  const state = initialState(args, target, planned, chromeState, harState);
  getContext().log = state.log;
  const skipped = await openStartPage(args, target, planned, chromeState, state);
  session.save(state);
  if (target.batchRow) batch.markRowRunning(target.batchRow.state.id, target.batchRow.row);
  return { target, planned, state, skipped };
}

async function commandStart(args: Args): Promise<number> {
  let hostPlan: HostPlan | null;
  try {
    hostPlan = parseHostPlan(args.stage, args.requirement);
  } catch (error) {
    print(`REJECTED: ${(error as Error).message}`);
    return FAILED;
  }
  const { target, planned, state, skipped } = await startSession({
    ...(args as StartSessionOptions),
    host_plan: hostPlan,
  });
  const pruned = autoPrune(openLogs());
  if (pruned) print(pruned);
  printStarted(args, target, planned.plan, state, skipped);
  if (args.run) return commandRun({ ...args, value: [], file: [], human_done: false });
  return OK;
}

export const startCommand: CommandDef = {
  name: "start",
  session: "required",
  spec: () => ({
    help: "Record Claude's plan and open the start page",
    options: [
      idOption(),
      { name: "goal", type: "string" },
      { name: "url", type: "string" },
      { name: "step", type: "string", multiple: true, help: 'A plan step. "[person] ..." is done by a person' },
      valueOption("Text Jev may type"),
      fileOption(),
      { name: "download-dir", type: "string", help: "Save files the page downloads here (local Chrome only)" },
      {
        name: "har",
        type: "string",
        metavar: "PATH",
        help: "Record HTTP traffic of the session to a HAR 1.2 file (Chrome or headless-shell only; contains cookies and page data)",
      },
      {
        name: "read-only",
        type: "boolean",
        help: "Refuse actions it can tell may change something: a non-GET form submit, a file, a button outside a form",
      },
      allowControlOption(),
      {
        name: "explore",
        type: "boolean",
        help: "Look for faults in a test environment: refuse requests outside --allow-domain, note console errors, 5xx and dead ends (webhand findings)",
      },
      {
        name: "allow-domain",
        type: "string",
        multiple: true,
        metavar: "HOST",
        help: "With --explore, a host the session may reach (and its subdomains), such as shop.test or localhost:8080",
      },
      {
        name: "max-total-actions",
        type: "int",
        metavar: "N",
        help: "With --explore, the most actions the whole session may take, across attempts",
      },
      { name: "service", type: "string", help: "Saved service information to give Jev, such as hotel-site" },
      { name: "runbook", type: "string", help: "A saved procedure (runbook), such as hotel/filter" },
      {
        name: "batch",
        type: "string",
        metavar: "ID[:N]",
        help: "Run the next pending row of a batch (or ID:N for 1-based row N) created by `webhand batch init`",
      },
      { name: "param", type: "string", multiple: true, metavar: "KEY=VALUE", help: "A runbook parameter" },
      { name: "allow-draft", type: "boolean", help: "Trial a runbook no person has approved yet" },
      ...viewOptions(),
      compareOption(),
      collectOption(),
      moreOption(),
      ...autonomyOptions(),
      ...hostPlanOptions(),
      { name: "session", type: "string", default: "new", help: "new (temporary) or profile:NAME (saved sign-in)" },
      {
        name: "auth",
        type: "string",
        metavar: "NAME",
        help: "Start signed in with a login saved by `auth save`. For a new session only: not with --id or profile:NAME",
      },
      engineOption(),
      { name: "headed", type: "boolean" },
      {
        name: "run",
        type: "boolean",
        help: "Hand to Jev right away in the same command instead of stopping after opening the start page",
      },
      { name: "max-attempts", type: "int", default: DEFAULT_ATTEMPTS },
      { name: "max-actions", type: "int", default: Budget.MAX_ACTIONS, help: "Per attempt" },
      { name: "max-decisions", type: "int", default: Budget.MAX_DECISIONS, help: "Per attempt" },
    ],
    conflicts: [
      ["auth", "id"],
      ["batch", "runbook"],
    ],
  }),
  run: commandStart,
};
