/**
 * NA: what a `browser_do` call does next, decided before Jev is asked anything: reject a checklist that was sent
 * back too often, stop for the host agent to write one, stop for a number's value, or run the plan.
 */

import * as agent from "../agent/index.ts";
import { missingNumericValue } from "../agent/value-guard.ts";
import type { Recorder } from "../core/metrics.ts";
import type * as session from "../storage/session.ts";
import { pauseForPlan } from "./do-plan-request.ts";

/** What the call knows about the checklist after reading the request. */
export interface PlanDecision {
  state: session.State;
  needsPlan: boolean;
  forcedPlan: boolean;
  invalidItems: string | null;
}

/** The names of the first three are the statuses the host agent sees. `plan_exec` runs the loop. */
export type NextAction =
  | { next: "plan_invalid"; result: agent.AgentResult }
  | { next: "needs_plan"; result: agent.AgentResult }
  | { next: "needs_value"; result: agent.AgentResult }
  | { next: "plan_exec" };

/**
 * A stepper reaches its number by clicks alone, so no fill ever asks for a value mid-loop and ValueGuard would stay
 * blind. Ask up front instead: the host re-calls with values, or accepts the shown number by supplying it.
 */
function needsValue(recorder: Recorder, state: session.State): agent.AgentResult | null {
  const numericMissing = missingNumericValue(state.page, state.plan);
  if (!numericMissing) return null;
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

/** NP, then NV: the first that applies ends the call. */
export function decideNextAction(recorder: Recorder, decision: PlanDecision): NextAction {
  if (decision.needsPlan) {
    const result = pauseForPlan(recorder, decision);
    return result.outcome === agent.PLAN_INVALID ? { next: "plan_invalid", result } : { next: "needs_plan", result };
  }
  const result = needsValue(recorder, decision.state);
  return result ? { next: "needs_value", result } : { next: "plan_exec" };
}
