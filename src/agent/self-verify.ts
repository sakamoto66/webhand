/** Jev checks the plan's expectations before its DONE reaches Claude. */

import { CLAIM_MET, CLAIM_NOT_MET } from "../policies/prompts.ts";
import type { Attempt } from "./attempt.ts";

/** Max Jev self-verification rejections per attempt before letting GOAL_REPORTED reach Claude. */
const MAX_SELF_VERIFY_REJECTIONS = 2;

export class SelfVerify {
  private rejections = 0;
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** True when expectations are unmet: they are added to the history and the instructions, and the attempt goes on. */
  async rejectsDone(): Promise<boolean> {
    const run = this.run;
    const { plan, policy } = run;
    if (!plan.expects?.length || !policy.verifyClaims || this.rejections >= MAX_SELF_VERIFY_REJECTIONS) return false;
    const verdicts = await policy.verifyClaims(run.page, run.activePlan(), plan.expects);
    run.throwIfAborted();
    run.flushCalls();
    const met = [...verdicts.entries()].filter(([, v]) => v === CLAIM_MET).map(([c]) => c);
    const unmet = [...verdicts.entries()].filter(([, v]) => v === CLAIM_NOT_MET).map(([c]) => c);
    const unknown = [...verdicts.entries()].filter(([, v]) => v !== CLAIM_MET && v !== CLAIM_NOT_MET).map(([c]) => c);
    run.recorder.event("self_verify", {
      attempt: run.number,
      met: met.length,
      unmet: unmet.length,
      unknown: unknown.length,
    });
    if (unmet.length === 0) return false;
    this.rejections += 1;
    run.tacticalHints.push(
      `Self-verification rejected premature DONE. Complete these unmet expectations before choosing DONE: ${unmet.join("; ")}`,
    );
    run.history.push({
      step: run.history.length + 1,
      attempt: run.number,
      kind: "verify",
      operation: "SELF_VERIFY",
      action: `Unmet expectations: ${unmet.join("; ")}`,
      text: null,
      url: run.page.url,
      page_changed: true,
    });
    run.onChange(run.page);
    return true;
  }
}
