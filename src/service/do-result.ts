/** The reply of `browser_do`: the status of an outcome, the page, and what changed since the last call. */

import * as agent from "../agent/index.ts";
import { BUDGET, FAILED, OK, UNCERTAIN } from "../commands/context.ts";
import type { HistoryEntry } from "../core/types.ts";
import type * as session from "../storage/session.ts";
import { compactElements, compactPageText, sessionArtifacts } from "./runtime.ts";
import type { DoResult, DoStatus } from "./types.ts";

const OUTCOME_STATUS: Record<string, DoStatus> = {
  [agent.GOAL_REPORTED]: "done",
  [agent.NEEDS_PLAN]: "needs_plan",
  [agent.PLAN_INVALID]: "plan_invalid",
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

function summarizeActions(history: HistoryEntry[], sinceIndex: number): string[] {
  return history.slice(sinceIndex).map((h) => {
    const label = h.action ? JSON.stringify(String(h.action).slice(0, 50)) : "";
    const op = String(h.operation ?? h.kind ?? "").toUpperCase();
    const changed = h.page_changed === false ? " (no change)" : "";
    return `${op}${label ? ` ${label}` : ""}${changed}`;
  });
}

export function buildDoResult(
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
            ...(agentResult.pending_items?.length ? { pending_items: agentResult.pending_items } : {}),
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
    exit_code:
      status === "uncertain" ? UNCERTAIN : status === "budget" ? BUDGET : status === "plan_invalid" ? FAILED : OK,
  };
}

/** What the session held before this call, to report only what changed. */
export function snapshotSession(state: session.State) {
  return {
    actions: state.history.length,
    // A replan call on an unchanged page need not resend its text.
    hadSession: state.history.length > 0 || Boolean(state.plan.checklist?.done?.length),
    url: typeof state.page?.url === "string" ? state.page.url : null,
    text: typeof state.page?.text === "string" ? state.page.text : null,
    done: new Set<string>(state.plan.checklist?.done ?? []),
  };
}

/** Adds the delta of a repeat call, and drops the page text and elements when the text is unchanged. */
export function addDelta(
  result: DoResult,
  before: ReturnType<typeof snapshotSession>,
  state: session.State,
  agentResult: agent.AgentResult,
): void {
  if (!before.hadSession) return;
  const textChanged = before.text === null || typeof state.page?.text !== "string" || state.page.text !== before.text;
  result.delta = {
    ...(agentResult.checklist
      ? {
          checklist_newly_done: agentResult.checklist.done.filter((id) => !before.done.has(id)),
        }
      : {}),
    page_url_changed: before.url !== null && state.page?.url !== before.url,
    page_text_changed: textChanged,
    ...(!textChanged ? { text_unchanged: true } : {}),
  };
  if (!textChanged) {
    delete result.text;
    delete result.elements;
  }
}
