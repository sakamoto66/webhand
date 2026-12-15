/** Jev wants to hand a step to Claude: when the page offers a safe way out of it, that is taken first. */

import { type Action, Decision } from "../core/types.ts";
import type { Attempt } from "./attempt.ts";

/** Ways out taken per attempt before an ESCALATE reaches Claude. */
const MAX_DECLINES = 2;

/** Pressing what declines is only done on a clear yes. */
const DECLINE_AT = 0.7;

export class Decline {
  private used = 0;
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** The click that declines, or null when Claude is to decide. */
  async choose(): Promise<Decision | null> {
    const run = this.run;
    const { policy } = run;
    if (!policy.decline || this.used >= MAX_DECLINES) return null;
    const actions: Action[] = (run.page.actions ?? []).filter((action: Action) => action.kind === "click");
    if (!actions.length) return null;
    const controls = actions.map((action, i) => ({ key: String(i + 1), label: String(action.label) }));
    const answer = await policy.decline(run.page, run.activePlan(), controls);
    run.throwIfAborted();
    run.flushCalls();
    const action = actions[Number(answer.key) - 1];
    const pressed = answer.noul >= DECLINE_AT;
    run.recorder.event("decline", { attempt: run.number, target: action.label, score: answer.noul, pressed });
    if (!pressed) return null;
    this.used += 1;
    run.tacticalHints.push(
      `The page asked for a step the goal does not ask for, and "${action.label}" was pressed to decline it. Reach the goal without that step.`,
    );
    return new Decision("CLICK", action, { confidence: answer.noul });
  }
}
