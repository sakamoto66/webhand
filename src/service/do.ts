/**
 * `browser_do` / `webhand do`: unified goal-driven Jev execution.
 *
 * - Auto-opens an isolated session if none is active
 * - Auto-matches approved Playbooks & injects Site Memory directly into Jev (0 Host LLM tokens)
 * - Runs Jev's hybrid DOM + Vision loop with optional list compare/collect and self-verification
 * - Supports `close: true` for 1-turn one-shot completion
 */

import { validateItems } from "../agent/checklist.ts";
import * as agent from "../agent/index.ts";
import * as readonly from "../agent/readonly.ts";
import { missingNumericValue } from "../agent/value-guard.ts";
import type { Hooks } from "../commands/context.ts";
import type { Recorder } from "../core/metrics.ts";
import type { Page, Policy } from "../core/types.ts";
import type { Driver } from "../ipc/remote.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import {
  matchPlaybooks,
  type Playbook,
  resolvePlaybookUrl,
  type SiteProfile,
  siteForPlaybook,
} from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import { pauseForPlan, planRequest } from "./do-plan-request.ts";
import { addDelta, buildDoResult, snapshotSession } from "./do-result.ts";
import { runChecklistScan } from "./do-scan.ts";
import {
  applyExternalChecklistCompletions,
  applyItemEdits,
  applySessionUpdates,
  migrateLegacyPlan,
  openNewSession,
} from "./do-session.ts";
import {
  attachDriver,
  exploreActionsLeft,
  getHooks,
  isSessionClosing,
  jevDiagnostic,
  loadCheckedPlaybook,
  recordFindings,
  runSessionOp,
  saveActiveSession,
  throwIfOpAborted,
  useSession,
  withPolicyRecorder,
} from "./runtime.ts";
import { executeSession } from "./session.ts";
import type { DoInput, DoResult } from "./types.ts";

function resolvePlaybookContext(input: DoInput, hasSession: boolean) {
  let matchedPb: Playbook | null = null;
  let matchedSite: SiteProfile | null = null;
  let domainFacts: string[] = [];
  let allowedDomains: string[] = [];
  let viewport: string | undefined;
  if (input.playbook) {
    matchedPb = loadCheckedPlaybook(input.playbook, {
      allowDraft: input.allow_draft,
      draftMessage: 'Playbook "{id}" is still draft. Approve it first or pass allow_draft=true for a trial.',
    });
    const parentSite = siteForPlaybook(matchedPb);
    if (parentSite && (parentSite.status === "approved" || input.allow_draft)) {
      matchedSite = parentSite;
    }
    domainFacts = [...new Set([...(matchedSite?.facts ?? []), ...matchedPb.facts])];
    allowedDomains = [...new Set([...(matchedSite?.allowed_domains ?? []), ...matchedPb.allowed_domains])];
    viewport = matchedPb.viewport ?? matchedSite?.viewport;
  } else if (!hasSession) {
    const auto = matchPlaybooks(input.url, input.goal, process.cwd(), input.params ?? {});
    matchedPb = auto.matched;
    matchedSite = auto.matchedSite;
    domainFacts = auto.domainFacts;
    allowedDomains = auto.allowedDomains;
    viewport = auto.matched?.viewport ?? auto.viewport;
  }
  return { matchedPb, matchedSite, domainFacts, allowedDomains, viewport };
}

/** The checklist this call carries, with its delta edits applied and validated. */
function readChecklistInput(input: DoInput, state: session.State | null) {
  // The external name is `checklist`/`checklist_edits`; `items`/`item_edits` remain as aliases.
  const rawItems = input.checklist ?? input.items;
  const rawEdits = input.checklist_edits ?? input.item_edits;
  // Delta edits merge onto the checklist this call carries, else the session checklist.
  const editedItems = rawEdits ? applyItemEdits(rawItems ?? state?.plan.items ?? [], rawEdits) : rawItems;
  const effectiveInput = editedItems ? { ...input, items: editedItems } : input;
  const itemProblems = effectiveInput.items?.length ? validateItems(effectiveInput.items) : [];
  const invalidItems = itemProblems.length ? itemProblems.join("; ") : null;
  // A rejected checklist is sent back to the host agent with the page, not thrown away.
  const safeInput = invalidItems ? { ...effectiveInput, items: undefined } : effectiveInput;
  const emptiedByEdits = Boolean(rawEdits && editedItems !== rawItems && editedItems?.length === 0);
  return { effectiveInput, safeInput, invalidItems, emptiedByEdits };
}

/** W1: the first call of a session opens it on the start page, with the plan the input or the playbook gives. */
async function openFirstCall(
  sid: string,
  { input, safeInput, context }: Request,
  hooks: Hooks,
  signal: AbortSignal,
): Promise<session.State> {
  const { matchedPb, matchedSite, domainFacts, allowedDomains, viewport } = context;
  const state = await openNewSession(
    sid,
    safeInput,
    hooks,
    matchedPb,
    matchedSite,
    domainFacts,
    allowedDomains,
    viewport,
    signal,
  );
  if (input.completed_items?.length || input.human_done) applyExternalChecklistCompletions(state, input);
  return state;
}

/** A: a later call keeps the open page and updates the session's plan with what the host sent. */
function updateFromHost(state: session.State, safeInput: DoInput): session.State {
  applySessionUpdates(state, safeInput);
  return state;
}

/** What this call asks for: the checklist with its edits applied, and the playbook it runs under. */
function readRequest(input: DoInput, loaded: session.State | null) {
  if (loaded) migrateLegacyPlan(loaded);
  const checklist = readChecklistInput(input, loaded);
  const context = resolvePlaybookContext(checklist.effectiveInput, Boolean(loaded));
  return { ...checklist, input, isNewSession: !loaded, context };
}

type Request = ReturnType<typeof readRequest>;

/** NP: whether the call stops for the host agent to write a checklist. */
function decidePlan(state: session.State, { input, isNewSession, context, invalidItems, emptiedByEdits }: Request) {
  migrateLegacyPlan(state);
  // Exempting every item leaves an empty checklist, which pauses for a new plan below.
  if (emptiedByEdits) state.plan.items = [];
  // The first MCP call on a new session always pauses at needs_plan after opening the page
  // (H1 goal/url -> open -> needs_plan -> host writes checklist -> evaluate), unless an
  // approved playbook already supplied the checklist. A checklist sent on that first call
  // is dropped; the host resends it on the next call after seeing the page evidence.
  const forcedPlan = Boolean(input.via_mcp && isNewSession && !context.matchedPb);
  if (forcedPlan) {
    state.plan.items = [];
    state.plan.checklist = { done: [] };
  }
  // Any active session without a checklist must pause for the host to write one.
  const needsPlan = Boolean(invalidItems) || forcedPlan || !state.plan.items?.length;
  return { state, needsPlan, forcedPlan, invalidItems };
}

type Prepared = ReturnType<typeof decidePlan>;

/** The page this call opens before the loop: the start page on a restart, or a new `url`. */
function targetUrlFor(input: DoInput, state: session.State): string | null {
  const rawTargetUrl = input.restart ? state.start_url : input.url && input.url !== state.page?.url ? input.url : null;
  return rawTargetUrl && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTargetUrl)
    ? resolvePlaybookUrl(rawTargetUrl, process.cwd(), { mustExist: true })
    : rawTargetUrl;
}

/** What one attempt runs with. */
interface AttemptDeps {
  driver: Driver;
  policy: Policy;
  recorder: Recorder;
  signal: AbortSignal;
  memory: SiteMemory | undefined;
  captureShots: boolean;
}

/** Runs Jev's loop, unless a number the goal needs has no value yet. */
async function runJevLoop(state: session.State, deps: AttemptDeps): Promise<agent.AgentResult> {
  const { driver, policy, recorder, signal, memory, captureShots } = deps;
  // A stepper reaches its number by clicks alone, so no fill ever asks for a value mid-loop and
  // ValueGuard would stay blind. Ask up front instead: the host re-calls with values, or accepts
  // the shown number by supplying it.
  const numericMissing = missingNumericValue(state.page, state.plan);
  if (numericMissing) {
    recorder.event("needs_value", {
      attempt: state.plan.attempt ?? 1,
      label: numericMissing.field.label,
    });
    return {
      outcome: agent.NEEDS_VALUE,
      detail: numericMissing.detail,
      field: numericMissing.field,
      page: state.page,
      actions: 0,
      decisions: 0,
      elapsed_ms: 0,
    };
  }
  const exploreLeft = exploreActionsLeft(state);
  return await agent.runAgent(
    driver,
    policy,
    state.plan,
    recorder,
    new agent.Budget(
      exploreLeft !== null ? Math.min(state.max_actions, exploreLeft) : state.max_actions,
      state.max_decisions,
    ),
    {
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
      screenshots: captureShots,
      signal,
      runChecklistAction: (item) => runChecklistScan(state, driver, policy, recorder, item),
    },
  );
}

/** Records on the session and in the log what the loop left behind. */
async function noteLoopResult(state: session.State, res: agent.AgentResult, deps: AttemptDeps): Promise<void> {
  const { driver, recorder, signal } = deps;
  throwIfOpAborted(signal);
  state.page = res.page;
  if (res.pending_items?.length) state.pending_checklist_items = res.pending_items;
  state.ran = true;
  recordFindings(state, driver, recorder);
  if (agent.CHECKED_OUTCOMES.includes(res.outcome)) {
    await agent.checkPage(driver, recorder, "escalation", state.plan.attempt ?? 1, state.page.url);
    throwIfOpAborted(signal);
  }
  if (res.jev) recorder.event("jev_failed", { attempt: state.plan.attempt ?? 1, ...res.jev });
}

/** One call's work on the open page. */
async function runAttempt(
  sid: string,
  input: DoInput,
  prepared: Prepared,
  targetUrl: string | null,
  deps: AttemptDeps,
): Promise<agent.AgentResult> {
  const { state, needsPlan } = prepared;
  const { driver, recorder, signal, captureShots } = deps;
  try {
    if (targetUrl) {
      state.page = await driver.observe();
      throwIfOpAborted(signal);
    }
    if (input.restart && captureShots) {
      await agent.captureScreenshot(
        driver,
        recorder,
        state.history.length,
        state.plan.attempt ?? 1,
        "restart",
        state.page?.url,
        0,
        true,
      );
      throwIfOpAborted(signal);
    }
    if (needsPlan) return pauseForPlan(recorder, prepared);
    const res = await runJevLoop(state, deps);
    await noteLoopResult(state, res, deps);
    return res;
  } catch (error) {
    if (!signal.aborted && !isSessionClosing(sid) && session.load(sid)) {
      const err = error instanceof Error ? error : new Error(String(error));
      recorder.event("error", { message: err.message, ...jevDiagnostic(err) });
    }
    // Persist progress made before the error (e.g. StalePage("Every tab is closed")),
    // unless a concurrent shutdown already cleared or is closing the session.
    saveActiveSession(sid, state);
    throw error;
  }
}

/** Attaches to the session's browser for one attempt and releases it, whatever happens. */
async function driveSession(
  sid: string,
  input: DoInput,
  prepared: Prepared,
  signal: AbortSignal,
): Promise<agent.AgentResult> {
  const { state } = prepared;
  const targetUrl = targetUrlFor(input, state);
  const { driver, release } = await attachDriver(state, targetUrl, state.view, sid);
  const memory = memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined;
  const captureShots =
    typeof state.screenshots === "boolean" ? state.screenshots : process.env.WEBHAND_SCREENSHOTS === "1";
  try {
    throwIfOpAborted(signal);
    return await withPolicyRecorder(
      state.log,
      (policy, recorder) =>
        runAttempt(sid, input, prepared, targetUrl, { driver, policy, recorder, signal, memory, captureShots }),
      { signal, sessionId: sid },
    );
  } finally {
    await release();
  }
}

/** Closes the session for `close: true` and carries the close's log and artifacts into the result. */
async function closeSession(result: DoResult, sid: string, reason: string, hooks: Hooks): Promise<void> {
  const closed = await executeSession({ action: "close", session: sid, status: "done", reason }, hooks);
  if (closed.status !== "already_closed") {
    result.closed = true;
  }
  result.log = closed.log ?? result.log;
  if (closed.har) result.har = closed.har;
  if (closed.screenshots) result.screenshots = closed.screenshots;
}

/** RET / RH2: saves what the call left on the session and builds the reply. */
function replyFor(
  sid: string,
  state: session.State,
  before: ReturnType<typeof snapshotSession>,
  agentResult: agent.AgentResult,
): DoResult {
  // Persist the loop's final done set (state items judged by Jev are not rebuilt from the plan
  // alone), so a later done-close can tell judged-done items from never-completed ones.
  if (agentResult.checklist) state.plan.checklist = { done: [...agentResult.checklist.done] };
  saveActiveSession(sid, state);
  const result = buildDoResult(state, sid, before.actions, agentResult);
  addDelta(result, before, state, agentResult);
  if (agentResult.outcome === agent.NEEDS_PLAN) result.plan_request = planRequest(state);
  return result;
}

/** H1: the first call of a session opens the page, then decides whether the host agent writes the checklist. */
async function firstCall(sid: string, input: DoInput, hooks: Hooks, signal: AbortSignal): Promise<Prepared> {
  const request = readRequest(input, null);
  const state = await openFirstCall(sid, request, hooks, signal); // W1
  return decidePlan(state, request); // NP
}

/** H2: a later call, whether it writes the checklist after `needs_plan` or edits it after a stop, updates the open session. */
function laterCall(loaded: session.State, input: DoInput): Prepared {
  const request = readRequest(input, loaded);
  const state = updateFromHost(loaded, request.safeInput); // A
  return decidePlan(state, request); // NP
}

export async function executeDo(input: DoInput, hooksOverride?: Hooks, parentSignal?: AbortSignal): Promise<DoResult> {
  const sid = useSession(input.session);
  const hooks = getHooks(hooksOverride);
  return await runSessionOp(
    sid,
    async ({ signal, markClosing }) => {
      const loaded = session.load(sid);
      const prepared = loaded
        ? laterCall(loaded, input) // H2
        : await firstCall(sid, input, hooks, signal); // H1
      const { state } = prepared;
      const before = snapshotSession(state);
      const agentResult = await driveSession(sid, input, prepared, signal); // R1, or the loop from NV
      const result = replyFor(sid, state, before, agentResult); // RET / RH2
      if (input.close && result.status === "done" && !signal.aborted && !isSessionClosing(sid)) {
        markClosing();
        await closeSession(result, sid, agentResult.detail ?? "Goal completed", hooks);
      }
      return result;
    },
    parentSignal,
  );
}
