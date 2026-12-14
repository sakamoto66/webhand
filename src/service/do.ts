/**
 * `browser_do` / `webhand do`: unified goal-driven Jev execution.
 *
 * Replaces `catalog` + `start` + `run` + `answer` + `replan` + `query` + `finish` with one compact verb:
 * - Auto-opens an isolated session if none is active
 * - Auto-matches approved Playbooks & injects Site Memory v2 directly into Jev (0 Host LLM tokens)
 * - Runs Jev's hybrid DOM + Vision loop with optional list compare/collect and self-verification
 * - Supports `close: true` for 1-turn one-shot completion
 */

import { resolve } from "node:path";
import * as agent from "../agent/index.ts";
import * as readonly from "../agent/readonly.ts";
import { resolveViewport, type ViewChoice } from "../browser/index.ts";
import { parseViewport } from "../browser/viewport.ts";
import { BUDGET, CliExit, deps, type Hooks, OK, UNCERTAIN } from "../commands/context.ts";
import { pageEvent, Recorder, safeUrl } from "../core/metrics.ts";
import type { HistoryEntry, Page, Plan, Step, Value } from "../core/types.ts";
import { engineFor } from "../engines/index.ts";
import { startHarRecorder, stopHarRecorder } from "../har/session.ts";
import type { Driver } from "../ipc/remote.ts";
import { JevPolicy } from "../policies/jev.ts";
import { type Collector, collectScan } from "../scans/collect.ts";
import { type Comparer, compareScan } from "../scans/compare.ts";
import { loadMore } from "../scans/more.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import { fillParams, loadPlaybook, matchPlaybooks, type Playbook } from "../storage/playbook.ts";
import { autoPrune } from "../storage/runs.ts";
import * as session from "../storage/session.ts";
import {
  attachDriver,
  compactElements,
  compactPageText,
  createPolicy,
  defaultLog,
  exploreActionsLeft,
  getHooks,
  jevDiagnostic,
  loggable,
  recordFindings,
  resolveEngine,
  useSession,
  validateUploadPath,
} from "./runtime.ts";
import { executeSession } from "./session.ts";
import type { DoInput, DoResult, DoStatus } from "./types.ts";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_EXPLORE_MAX_TOTAL = 30;

function valuesFromRecord(record?: Record<string, string>): Value[] {
  if (!record) return [];
  return Object.entries(record).map(([label, value]) => ({ label, value: String(value) }));
}

function mergeValues(existing: Value[], incoming: Value[]): Value[] {
  const map = new Map<string, Value>();
  for (const v of existing) map.set(v.label, v);
  for (const v of incoming) map.set(v.label, v);
  return [...map.values()];
}

function parseStepStrings(steps?: string[]): Step[] {
  return (steps ?? []).map((raw) => {
    const trimmed = raw.trim();
    if (/^\[person\]\s+/i.test(trimmed)) {
      return { actor: "human", instruction: trimmed.replace(/^\[person\]\s+/i, "") };
    }
    return { instruction: trimmed };
  });
}

function mapOutcome(outcome: string): DoStatus {
  switch (outcome) {
    case agent.GOAL_REPORTED:
      return "done";
    case agent.NEEDS_VALUE:
      return "needs_value";
    case agent.NEEDS_HUMAN:
      return "needs_human";
    case agent.ESCALATE:
      return "escalate";
    case agent.STUCK:
      return "stuck";
    case agent.BLOCKED:
      return "blocked";
    case agent.READ_ONLY:
      return "read_only";
    case agent.UNCERTAIN:
      return "uncertain";
    case agent.ATTEMPT_BUDGET:
      return "budget";
    case agent.JEV_FAILED:
      return "jev_failed";
    default:
      return "error";
  }
}

function summarizeActions(history: HistoryEntry[], sinceIndex: number): string[] {
  return history.slice(sinceIndex).map((h) => {
    const label = h.action ? JSON.stringify(String(h.action).slice(0, 50)) : "";
    const op = String(h.operation ?? h.kind ?? "").toUpperCase();
    const changed = h.page_changed === false ? " (no change)" : "";
    return `${op}${label ? ` ${label}` : ""}${changed}`;
  });
}

function buildView(input: DoInput): ViewChoice | null {
  const view: ViewChoice = {};
  if (input.focus?.length) view.focus = input.focus;
  if (input.skip?.length) view.skip = input.skip;
  if (input.read?.length && !input.read.includes("none")) view.read = input.read;
  return Object.keys(view).length ? view : null;
}

async function openNewSession(
  input: DoInput,
  hooks: Hooks,
  matchedPb: Playbook | null,
  domainFacts: string[],
  allowedDomains: string[],
): Promise<session.State> {
  if (input.auth && input.profile) {
    throw new CliExit("Cannot use both `auth` and `profile` on the same session.");
  }
  if (input.mode === "explore" && input.profile) {
    throw new CliExit("Explore mode refuses saved profiles; use a throwaway session or test-account `auth`.");
  }
  if (input.mode === "explore" && !input.allow_domains?.length) {
    throw new CliExit("Explore mode requires `allow_domains`.");
  }

  let startUrl = input.url?.trim() || "";
  let goal = input.goal?.trim() || "";
  let steps = parseStepStrings(input.steps);
  let values = valuesFromRecord(input.values);
  const facts = [...domainFacts];
  let mode = input.mode ?? "normal";

  if (matchedPb) {
    const params = input.params ?? {};
    if (!startUrl && matchedPb.start_url) startUrl = fillParams(matchedPb.start_url, params);
    if (!goal) goal = fillParams(matchedPb.title, params);
    if (!steps.length && matchedPb.steps.length) {
      steps = parseStepStrings(matchedPb.steps.map((s) => fillParams(s, params)));
    }
    // Playbook params also become available typed values for Jev
    const paramValues: Value[] = Object.entries(params).map(([k, v]) => ({ label: k, value: v }));
    values = mergeValues(paramValues, values);
    for (const f of matchedPb.facts) {
      if (!facts.includes(f)) facts.push(f);
    }
    if (matchedPb.mode === "read_only" && !input.mode) mode = "read_only";
  }

  if (!startUrl) {
    throw new CliExit("`url` is required when starting a new session (or specify a playbook with `start_url`).");
  }
  if (!goal) {
    throw new CliExit("`goal` is required (or specify a playbook).");
  }

  const engine = resolveEngine({
    engine: input.engine,
    chrome: input.chrome,
    headed: Boolean(input.headed),
    profile: input.profile ?? null,
  });
  const engineDef = engineFor(engine);
  const effectiveAllowed = [...new Set([...(input.allow_domains ?? []), ...allowedDomains])];
  if (input.mode === "explore" && !engineDef.capabilities.explore) {
    throw new CliExit("--mode explore needs a local Linux Chrome (--engine chrome or headless-shell)");
  }
  if (input.har && !engineDef.capabilities.har) {
    throw new CliExit("--har needs Chrome or headless-shell (--engine chrome, chrome:windows, or headless-shell)");
  }
  if (
    (input.download_dir || (input.files && Object.keys(input.files).length > 0)) &&
    !engineDef.capabilities.localFiles
  ) {
    throw new CliExit(
      "--file and --download-dir need a local Chrome (--engine chrome, chrome:windows, or headless-shell)",
    );
  }
  if (input.download_dir && engineDef.id === "chrome:windows") {
    throw new CliExit(
      "--download-dir needs Linux Chrome (--engine chrome or headless-shell): the Windows Chrome cannot save to its paths",
    );
  }
  if (effectiveAllowed.length > 0 && !engineDef.capabilities.allowedDomains) {
    throw new CliExit(`Engine ${engineDef.label} does not support allowed_domains enforcement.`);
  }

  if (!process.env.TYPESAFE_API_KEY?.trim()) {
    throw new CliExit(
      "TYPESAFE_API_KEY is not set. Export TYPESAFE_API_KEY in your shell profile and restart your coding agent.",
    );
  }
  // Instantiate policy check early when using live Jev so misconfiguration fails before launching Chrome.
  const precheck = createPolicy();
  await precheck.close?.();

  const viewport = matchedPb?.viewport ? parseViewport(matchedPb.viewport, "playbook.viewport") : resolveViewport();
  const chromeState = await deps.startChrome({
    headed: Boolean(input.headed),
    profile: input.profile ?? null,
    engine,
    viewport,
  });

  if (hooks.beforeStart) {
    await hooks.beforeStart(chromeState);
  }

  let harState = null;
  if (input.har) {
    if (typeof chromeState.port !== "number") {
      throw new CliExit("`har` recording requires a local Chrome engine with a debugging port.");
    }
    harState = await startHarRecorder(chromeState.port, resolve(input.har));
  }

  const log = hooks.log ?? defaultLog(hooks.task ?? matchedPb?.id.replace(/\//g, "-") ?? "do");
  autoPrune();
  const files = valuesFromRecord(input.files).map((f) => ({ label: f.label, value: validateUploadPath(f.value) }));

  const plan: Plan = {
    goal,
    steps,
    values,
    ...(files.length ? { files } : {}),
    notes: [],
    attempt: 1,
    ...(facts.length ? { service: { description: matchedPb?.title ?? "", facts } } : {}),
    ...(input.list_mode?.kind === "compare" ? { compare: input.list_mode.criterion } : {}),
    ...(input.list_mode?.kind === "collect" ? { collect: input.list_mode.criterion } : {}),
    ...(input.list_mode?.more ? { more: input.list_mode.more } : {}),
    ...(input.expect?.length ? { expects: input.expect } : {}),
    ...(input.recover ? { recover: true } : {}),
  };

  const state: session.State = {
    ...chromeState,
    engine,
    log,
    task: hooks.task ?? null,
    meta: hooks.meta ?? null,
    har: harState,
    start_url: startUrl,
    playbook: matchedPb?.id ?? null,
    plan,
    view: buildView(input),
    history: [],
    decisions: 0,
    ran: false,
    max_attempts: DEFAULT_MAX_ATTEMPTS,
    max_actions: input.max_actions ?? agent.Budget.MAX_ACTIONS,
    max_decisions: agent.Budget.MAX_DECISIONS,
    download_dir: input.download_dir ? resolve(input.download_dir) : null,
    allowed_domains: effectiveAllowed.length ? effectiveAllowed : null,
    read_only: mode === "read_only" ? { allow: input.allow_controls ?? [] } : null,
    explore:
      mode === "explore"
        ? {
            allow: input.allow_domains ?? [],
            max_total: input.max_total_actions ?? DEFAULT_EXPLORE_MAX_TOTAL,
            findings: [],
          }
        : null,
    page: null,
  };

  const { driver, release } = await attachDriver(state, input.auth ? null : startUrl, state.view);
  try {
    if (input.auth) {
      const saved = authStore.load(input.auth);
      await driver.restore(saved.state, startUrl);
    }
    state.page = await driver.observe();
    const recorder = new Recorder(state.log);
    try {
      recorder.event("run_start", {
        goal: plan.goal,
        url: safeUrl(startUrl),
        task: state.task,
        playbook: state.playbook,
        mode,
      });
      recorder.event("page", pageEvent(state.page, 1));
      await agent.checkPage(driver, recorder, "start", 1, state.page.url);
    } finally {
      recorder.close();
    }
  } catch (error) {
    await release();
    if (harState) await stopHarRecorder(harState).catch(() => {});
    await session.stopChrome(state).catch(() => {});
    throw error;
  }
  await release();
  session.save(state);
  return state;
}

async function runListScans(
  state: session.State,
  driver: Driver,
  policy: ReturnType<typeof createPolicy>,
  recorder: Recorder,
): Promise<boolean> {
  const plan: Plan = state.plan;
  const ro = readonly.inForce(state);
  const refuse = ro ? (act: Parameters<typeof readonly.refusal>[0]) => readonly.refusal(act, ro) : null;
  const more = plan.more
    ? loadMore(
        driver,
        policy as unknown as Parameters<typeof loadMore>[1],
        plan,
        plan.more,
        recorder,
        plan.attempt ?? 1,
        refuse,
      )
    : null;
  if (plan.compare && !plan.compared) {
    const { compared, page } = await compareScan(driver, policy as unknown as Comparer, plan, plan.compare, recorder, {
      attempt: plan.attempt ?? 1,
      loadMore: more,
    });
    plan.compared = {
      criterion: plan.compare,
      best: compared.best,
      rounds: compared.rounds,
      stopped: compared.stopped,
      ...(compared.pages ? { pages: compared.pages } : {}),
    };
    state.page = page;
  }
  if (plan.collect && !plan.collected) {
    const { collected, page } = await collectScan(
      driver,
      policy as unknown as Collector,
      plan,
      plan.collect,
      recorder,
      {
        attempt: plan.attempt ?? 1,
        loadMore: more,
      },
    );
    plan.collected = {
      criterion: plan.collect,
      items: collected.items,
      matched: collected.items.length,
      seen: collected.seen,
      rounds: collected.rounds,
      stopped: collected.stopped,
      ...(collected.pages ? { pages: collected.pages } : {}),
    };
    state.page = page;
    return true;
  }
  return false;
}

export async function executeDo(input: DoInput, hooksOverride?: Hooks): Promise<DoResult> {
  const sid = useSession(input.session);
  const hooks = getHooks(hooksOverride);
  let state = session.load();
  let matchedPb: Playbook | null = null;
  let domainFacts: string[] = [];
  let allowedDomains: string[] = [];

  if (input.playbook) {
    const pb = loadPlaybook(input.playbook);
    if (!pb) throw new CliExit(`Playbook not found: ${input.playbook}`);
    if (pb.status !== "approved" && !input.allow_draft) {
      throw new CliExit(`Playbook "${pb.id}" is still draft. Approve it first or pass allow_draft=true for a trial.`);
    }
    matchedPb = pb;
    domainFacts = [...pb.facts];
    allowedDomains = [...pb.domains];
  } else if (!state) {
    const auto = matchPlaybooks(input.url, input.goal);
    matchedPb = auto.matched;
    domainFacts = auto.domainFacts;
    allowedDomains = auto.allowedDomains;
  }

  if (!state) {
    state = await openNewSession(input, hooks, matchedPb, domainFacts, allowedDomains);
  } else {
    // Update existing session state cleanly without requiring separate replan/answer/run commands
    const plan: Plan = state.plan;
    if (input.values) plan.values = mergeValues(plan.values ?? [], valuesFromRecord(input.values));
    if (input.files) {
      const incoming = valuesFromRecord(input.files).map((f) => ({
        label: f.label,
        value: validateUploadPath(f.value),
      }));
      plan.files = mergeValues(plan.files ?? [], incoming);
    }
    if (input.goal && input.goal.trim() !== plan.goal) {
      plan.goal = input.goal.trim();
    }
    if (input.steps?.length) {
      plan.steps = parseStepStrings(input.steps);
    }
    if (input.expect?.length) plan.expects = input.expect;
    if (input.allow_controls?.length && state.read_only) {
      state.read_only.allow = [...new Set([...state.read_only.allow, ...input.allow_controls])];
    }
    if (input.list_mode) {
      if (input.list_mode.kind === "compare") {
        plan.compare = input.list_mode.criterion;
        plan.compared = null;
      } else {
        plan.collect = input.list_mode.criterion;
        plan.collected = null;
      }
      if (input.list_mode.more) plan.more = input.list_mode.more;
    }
    if (input.note) {
      plan.instructions = [...(plan.instructions ?? []), input.note];
      if (!input.restart && (!input.url || input.url === state.page?.url) && state.page?.url) {
        const urls = new Set(plan.whole_urls ?? []);
        urls.add(String(state.page.url));
        plan.whole_urls = [...urls];
      }
      if (memoryEnabled() && state.page?.url) {
        new SiteMemory(undefined, memoryUseEnabled()).recordLesson(state.page.url, input.note);
      }
    }
    if (input.restart) {
      const nextAttempt = (plan.attempt ?? 1) + 1;
      if (nextAttempt > state.max_attempts) {
        throw new CliExit(`Attempt limit (${state.max_attempts}) reached. Close session as blocked.`);
      }
      plan.attempt = nextAttempt;
      if (input.note) plan.notes = [...(plan.notes ?? []), input.note];
      state.decisions = 0;
    }
    if (input.human_done) {
      plan.instructions = [
        ...(plan.instructions ?? []),
        "The user completed the manual step in the browser. Continue from the current page.",
      ];
    }
    const newView = buildView(input);
    if (newView) state.view = newView;
  }

  const beforeCount = state.history.length;
  const targetUrl = input.restart ? state.start_url : input.url && input.url !== state.page?.url ? input.url : null;
  const { driver, release } = await attachDriver(state, targetUrl, state.view);
  const policy = createPolicy();
  const recorder = new Recorder(state.log);
  const memory = memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined;

  let agentResult: agent.AgentResult;
  try {
    if (targetUrl) {
      state.page = await driver.observe();
    }

    const collectedOnly = await runListScans(state, driver, policy, recorder);
    if (collectedOnly && !state.plan.steps?.length) {
      agentResult = {
        outcome: agent.GOAL_REPORTED,
        detail: "Collected matching list items",
        page: state.page,
        actions: 0,
        decisions: 0,
        elapsed_ms: 0,
      };
    } else {
      const left = exploreActionsLeft(state);
      const maxActions = left !== null ? Math.min(state.max_actions, left) : state.max_actions;
      const budget = new agent.Budget(maxActions, state.max_decisions);
      agentResult = await agent.runAgent(driver, policy, state.plan, recorder, budget, {
        history: state.history,
        page: state.page,
        decisions: state.decisions,
        onChange: (p: Page) => {
          state.page = p;
        },
        onDecision: (count: number) => {
          state.decisions = count;
        },
        memory,
        readOnly: readonly.inForce(state),
      });
    }

    state.page = agentResult.page;
    state.ran = true;
    recordFindings(state, driver, recorder);

    if (agent.CHECKED_OUTCOMES.includes(agentResult.outcome)) {
      await agent.checkPage(driver, recorder, "escalation", state.plan.attempt ?? 1, state.page.url);
    }
    if (agentResult.jev) {
      recorder.event("jev_failed", { attempt: state.plan.attempt ?? 1, ...agentResult.jev });
    }
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    recorder.event("error", { message: err.message, ...jevDiagnostic(err) });
    throw error;
  } finally {
    recorder.close();
    if (policy instanceof JevPolicy) await policy.close();
    else await policy.close?.();
    await release();
  }

  session.save(state);

  const status = mapOutcome(agentResult.outcome);
  const needElements = status !== "done";
  const result: DoResult = {
    status,
    session: sid,
    url: String(state.page?.url ?? ""),
    title: String(state.page?.title ?? ""),
    attempt: state.plan.attempt ?? 1,
    actions: summarizeActions(state.history, beforeCount),
    text: compactPageText(state.page),
    ...(needElements ? { elements: compactElements(state.page).items } : {}),
    ...(status !== "done"
      ? {
          needs: {
            ...(agentResult.detail ? { why: agentResult.detail } : {}),
            ...(agentResult.field ? { field: agentResult.field } : {}),
          },
        }
      : {}),
    ...(state.plan.compared ? { compared: state.plan.compared } : {}),
    ...(state.plan.collected ? { collected: state.plan.collected } : {}),
    ...(state.playbook ? { matched_playbook: state.playbook } : {}),
    ...(state.explore ? { signals_count: state.explore.findings?.length ?? 0 } : {}),
    log: state.log,
    exit_code: status === "uncertain" ? UNCERTAIN : status === "budget" ? BUDGET : OK,
  };

  if (input.close && status === "done") {
    const closed = await executeSession(
      { action: "close", session: sid, status: "done", reason: agentResult.detail ?? "Goal completed" },
      hooks,
    );
    result.closed = true;
    result.log = closed.log ?? result.log;
  }

  // Keep reference to loggable for type hygiene
  void loggable(state.plan);
  return result;
}
