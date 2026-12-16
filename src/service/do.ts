/**
 * `browser_do` / `webhand do`: unified goal-driven Jev execution.
 *
 * - Auto-opens an isolated session if none is active
 * - Auto-matches approved Playbooks & injects Site Memory directly into Jev (0 Host LLM tokens)
 * - Runs Jev's hybrid DOM + Vision loop with optional list compare/collect and self-verification
 * - Supports `close: true` for 1-turn one-shot completion
 */

import { MAX_ITEMS, validateItems } from "../agent/checklist.ts";
import * as agent from "../agent/index.ts";
import * as readonly from "../agent/readonly.ts";
import { missingNumericValue } from "../agent/value-guard.ts";
import { BUDGET, type Hooks, OK, UNCERTAIN } from "../commands/context.ts";
import type { Recorder } from "../core/metrics.ts";
import type { HistoryEntry, Page, Plan, Policy } from "../core/types.ts";
import type { Driver } from "../ipc/remote.ts";
import { type Collector, collectScan } from "../scans/collect.ts";
import { type Comparer, compareScan } from "../scans/compare.ts";
import { loadMore } from "../scans/more.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import {
  matchPlaybooks,
  type Playbook,
  resolvePlaybookUrl,
  type SiteProfile,
  siteForPlaybook,
} from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import { applySessionUpdates, openNewSession } from "./do-session.ts";
import {
  attachDriver,
  compactElements,
  compactPageText,
  exploreActionsLeft,
  getHooks,
  isSessionClosing,
  jevDiagnostic,
  loadCheckedPlaybook,
  recordFindings,
  runSessionOp,
  saveActiveSession,
  sessionArtifacts,
  throwIfOpAborted,
  useSession,
  withPolicyRecorder,
} from "./runtime.ts";
import { executeSession } from "./session.ts";
import type { DoInput, DoResult, DoStatus } from "./types.ts";

const OUTCOME_STATUS: Record<string, DoStatus> = {
  [agent.GOAL_REPORTED]: "done",
  [agent.NEEDS_PLAN]: "needs_plan",
  [agent.NEEDS_VALUE]: "needs_value",
  [agent.NEEDS_HUMAN]: "needs_human",
  [agent.ESCALATE]: "escalate",
  [agent.STUCK]: "stuck",
  [agent.BLOCKED]: "blocked",
  [agent.READ_ONLY]: "read_only",
  [agent.UNCERTAIN]: "uncertain",
  [agent.ATTEMPT_BUDGET]: "budget",
  [agent.JEV_FAILED]: "jev_failed",
};

/** What the host agent needs to write a checklist for a new session: the page, its fields, and the item format. */
function planRequest(state: session.State): NonNullable<DoResult["plan_request"]> {
  const secret = (action: Record<string, unknown>): boolean =>
    /password|passwd|パスワード/i.test(
      [action.role, action.type, action.label, action.placeholder].filter(Boolean).join(" "),
    );
  const fields = ((state.page?.actions ?? []) as Record<string, unknown>[])
    .filter((action) => ["fill", "select", "upload"].includes(String(action.kind)))
    .filter((action) => !secret(action))
    .map((action) => {
      const field: Record<string, unknown> = { kind: action.kind, label: action.label };
      for (const key of ["role", "placeholder", "pattern", "value", "current_value", "options"]) {
        if (action[key] !== undefined && action[key] !== "") field[key] = action[key];
      }
      return field;
    });
  return {
    goal: state.plan.goal,
    url: String(state.page?.url ?? ""),
    title: String(state.page?.title ?? ""),
    fields,
    format: [
      "items: [{ id, what, done_when, requires?, kind?, actor?, type? }]",
      "id: 1-32 letters, digits, _ or - (the host agent's own; other items refer to it)",
      "what: what must become true, in words; do not write how",
      "done_when: a check expectation (field:, checked:, count:, url:, title:, text:, no-text:) or a sentence Jev judges",
      "requires: an AND of ids; an entry that is an array is an OR of those ids",
      "kind: act (default) or condition (true or not; no operation of its own)",
      "actor: agent (default), human (a person acts in the window), host (work outside the browser)",
      "type: state (default, judged again on every page) or event (stays done once seen done)",
      `at most ${MAX_ITEMS} items`,
    ],
  };
}

function summarizeActions(history: HistoryEntry[], sinceIndex: number): string[] {
  return history.slice(sinceIndex).map((h) => {
    const label = h.action ? JSON.stringify(String(h.action).slice(0, 50)) : "";
    const op = String(h.operation ?? h.kind ?? "").toUpperCase();
    const changed = h.page_changed === false ? " (no change)" : "";
    return `${op}${label ? ` ${label}` : ""}${changed}`;
  });
}

async function runListScans(
  state: session.State,
  driver: Driver,
  policy: Policy,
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
      { attempt: plan.attempt ?? 1, loadMore: more },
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

function buildDoResult(
  state: session.State,
  sid: string,
  beforeCount: number,
  agentResult: agent.AgentResult,
): DoResult {
  const status: DoStatus = OUTCOME_STATUS[agentResult.outcome] ?? "error";
  const needElements = status !== "done";
  return {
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
    ...(agentResult.checklist ? { checklist: agentResult.checklist } : {}),
    ...(state.playbook ? { matched_playbook: state.playbook } : {}),
    ...(state.site ? { matched_site: state.site } : {}),
    ...(state.explore ? { signals_count: state.explore.findings?.length ?? 0 } : {}),
    log: state.log,
    ...sessionArtifacts(state),
    exit_code: status === "uncertain" ? UNCERTAIN : status === "budget" ? BUDGET : OK,
  };
}

export async function executeDo(input: DoInput, hooksOverride?: Hooks, parentSignal?: AbortSignal): Promise<DoResult> {
  const sid = useSession(input.session);
  const hooks = getHooks(hooksOverride);
  return await runSessionOp(
    sid,
    async ({ signal, markClosing }) => {
      let state = session.load(sid);
      const isNew = !state;
      const itemProblems = input.items?.length ? validateItems(input.items) : [];
      const invalidItems = itemProblems.length ? itemProblems.join("; ") : null;
      // A rejected checklist is sent back to the host agent with the page, not thrown away.
      const safeInput = invalidItems ? { ...input, items: undefined } : input;
      const { matchedPb, matchedSite, domainFacts, allowedDomains, viewport } = resolvePlaybookContext(
        input,
        Boolean(state),
      );

      if (!state) {
        state = await openNewSession(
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
      } else applySessionUpdates(state, safeInput);
      // A new session without items and without an old-style plan asks the host agent to write the checklist.
      const needsPlan =
        process.env.WEBHAND_CHECKLIST !== "0" &&
        (Boolean(invalidItems) ||
          (isNew &&
            !state.plan.items?.length &&
            !state.plan.steps.length &&
            !state.plan.compare &&
            !state.plan.collect &&
            !state.plan.expects?.length));

      const beforeCount = state.history.length;
      const rawTargetUrl = input.restart
        ? state.start_url
        : input.url && input.url !== state.page?.url
          ? input.url
          : null;
      const targetUrl =
        rawTargetUrl && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTargetUrl)
          ? resolvePlaybookUrl(rawTargetUrl, process.cwd(), { mustExist: true })
          : rawTargetUrl;
      const { driver, release } = await attachDriver(state, targetUrl, state.view, sid);
      const memory = memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined;
      const captureShots =
        typeof state.screenshots === "boolean" ? state.screenshots : process.env.WEBHAND_SCREENSHOTS === "1";

      let agentResult: agent.AgentResult;
      try {
        throwIfOpAborted(signal);
        agentResult = await withPolicyRecorder(
          state.log,
          async (policy, recorder) => {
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
              if (needsPlan) {
                const request = planRequest(state);
                recorder.event("needs_plan", {
                  attempt: 1,
                  fields: request.fields.length,
                  ...(invalidItems ? { rejected: true } : {}),
                });
                return {
                  outcome: agent.NEEDS_PLAN,
                  detail: invalidItems
                    ? `items were rejected: ${invalidItems}`
                    : "write the checklist for this page and call again with items",
                  page: state.page,
                  actions: 0,
                  decisions: 0,
                  elapsed_ms: 0,
                };
              }
              const collectedOnly = await runListScans(state, driver, policy, recorder);
              throwIfOpAborted(signal);
              // A stepper reaches its number by clicks alone, so no fill ever asks for a value mid-loop and
              // ValueGuard would stay blind. Ask up front instead: the host re-calls with values, or accepts
              // the shown number by supplying it.
              const numericMissing =
                collectedOnly && !state.plan.steps?.length ? null : missingNumericValue(state.page, state.plan);
              if (numericMissing) {
                recorder.event("needs_value", {
                  attempt: state.plan.attempt ?? 1,
                  label: numericMissing.field.label,
                });
              }
              const res: agent.AgentResult = numericMissing
                ? {
                    outcome: agent.NEEDS_VALUE,
                    detail: numericMissing.detail,
                    field: numericMissing.field,
                    page: state.page,
                    actions: 0,
                    decisions: 0,
                    elapsed_ms: 0,
                  }
                : collectedOnly && !state.plan.steps?.length
                  ? {
                      outcome: agent.GOAL_REPORTED,
                      detail: "Collected matching list items",
                      page: state.page,
                      actions: 0,
                      decisions: 0,
                      elapsed_ms: 0,
                    }
                  : await agent.runAgent(
                      driver,
                      policy,
                      state.plan,
                      recorder,
                      new agent.Budget(
                        exploreActionsLeft(state) !== null
                          ? Math.min(state.max_actions, exploreActionsLeft(state) as number)
                          : state.max_actions,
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
                      },
                    );

              throwIfOpAborted(signal);
              state.page = res.page;
              state.ran = true;
              recordFindings(state, driver, recorder);
              if (agent.CHECKED_OUTCOMES.includes(res.outcome)) {
                await agent.checkPage(driver, recorder, "escalation", state.plan.attempt ?? 1, state.page.url);
                throwIfOpAborted(signal);
              }
              if (res.jev) recorder.event("jev_failed", { attempt: state.plan.attempt ?? 1, ...res.jev });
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
          },
          { signal, sessionId: sid },
        );
      } finally {
        await release();
      }

      saveActiveSession(sid, state);
      const result = buildDoResult(state, sid, beforeCount, agentResult);
      if (agentResult.outcome === agent.NEEDS_PLAN) result.plan_request = planRequest(state);
      if (input.close && result.status === "done" && !signal.aborted && !isSessionClosing(sid)) {
        markClosing();
        const closed = await executeSession(
          { action: "close", session: sid, status: "done", reason: agentResult.detail ?? "Goal completed" },
          hooks,
        );
        if (closed.status !== "already_closed") {
          result.closed = true;
        }
        result.log = closed.log ?? result.log;
        if (closed.har) result.har = closed.har;
        if (closed.screenshots) result.screenshots = closed.screenshots;
      }
      return result;
    },
    parentSignal,
  );
}
