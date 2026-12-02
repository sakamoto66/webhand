/** Jev's loop on a session, as `run` and `query` both start it. */

import type * as agent from "../agent/index.ts";
import { Budget, runAgent } from "../agent/index.ts";
import { inForce } from "../agent/readonly.ts";
import type { Recorder } from "../core/metrics.ts";
import type { Policy } from "../core/types.ts";
import type { Driver } from "../ipc/remote.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";

/**
 * Runs Jev toward the plan's goal with at most maxActions actions in the attempt. The state follows the page and the
 * decisions as they happen, and takes the outcome, which is logged as `escalation`. The caller saves the state.
 */
export async function runSessionAgent(
  state: session.State,
  browser: Driver,
  policy: Policy,
  recorder: Recorder,
  maxActions: number,
  afterChange?: () => void,
): Promise<agent.AgentResult> {
  const result = await runAgent(browser, policy, state.plan, recorder, new Budget(maxActions, state.max_decisions), {
    history: state.history,
    readOnly: inForce(state),
    page: state.page,
    decisions: state.attempt_decisions,
    // Remember what operations did, for the next run on the site (WEBHAND_MEMORY=0 turns it off).
    memory: memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined,
    onChange: (page) => {
      state.page = page;
      session.save(state);
      afterChange?.();
    },
    onDecision: (count) => {
      state.attempt_decisions = count;
      state.decisions += 1;
    },
  });
  state.page = result.page;
  state.outcome = result.outcome;
  recorder.event("escalation", {
    reason: result.outcome,
    attempt: state.plan.attempt,
    detail: result.detail,
    ...(result.jev ? { jev: result.jev } : {}),
  });
  return result;
}
