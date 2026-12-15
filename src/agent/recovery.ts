/** Non-destructive tactical recovery before an attempt stops as STUCK. */

import { RECOVERY_ESCALATE, RECOVERY_STRATEGIES } from "../policies/prompts.ts";
import { scroll } from "../scans/list-scanner.ts";
import type { Attempt } from "./attempt.ts";
import { type AgentResult, STUCK } from "./outcomes.ts";

/** Max non-destructive tactical recoveries per attempt before stopping as STUCK. */
const MAX_RECOVERIES = 2;

export class Recovery {
  private used = 0;
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** Stops the attempt, unless Jev picks a recovery that keeps it going: then null. */
  async stopOrRecover(stopOutcome: string, stopDetail: string): Promise<AgentResult | null> {
    const { plan, policy } = this.run;
    const canRecover =
      stopOutcome === STUCK &&
      Boolean(plan.recover) &&
      Boolean(policy.recover) &&
      this.used < MAX_RECOVERIES &&
      !stopDetail.includes("cannot see");
    if (canRecover) {
      try {
        if (await this.recover()) return null;
      } catch (error) {
        if (this.run.signal?.aborted) throw error;
        this.run.flushCalls();
        const failed = this.run.failure(error);
        if (failed) return failed;
        // Non-fatal recovery failure falls through to normal STUCK escalation.
      }
    }
    this.run.throwIfAborted();
    return this.run.finish(stopOutcome, stopDetail);
  }

  /** Asks Jev for a recovery and applies it. False when Jev chose to escalate. */
  private async recover(): Promise<boolean> {
    const run = this.run;
    if (!run.policy.recover) return false;
    const picked = await run.policy.recover(run.page, run.activePlan(), run.history);
    run.throwIfAborted();
    run.flushCalls();
    run.recorder.event("tactical_recovery", {
      attempt: run.number,
      strategy: picked.strategy,
      confidence: picked.confidence,
    });
    if (picked.strategy === RECOVERY_ESCALATE) return false;
    this.used += 1;
    if (picked.strategy === "SCROLL_TO_TOP" && (run.page.scroll?.y ?? 0) > 0) {
      await run.browser.act(scroll(-run.page.scroll.y), run.page);
      run.throwIfAborted();
      run.page = await run.browser.observe();
      run.throwIfAborted();
    }
    const guidance = RECOVERY_STRATEGIES[picked.strategy] ?? picked.strategy;
    run.tacticalHints.push(`Tactical recovery (${picked.strategy}): ${guidance}`);
    run.history.push({
      step: run.history.length + 1,
      attempt: run.number,
      kind: "recovery",
      operation: "RECOVERY",
      action: `Tactical recovery: ${picked.strategy}`,
      text: null,
      url: run.page.url,
      page_changed: true,
    });
    run.onChange(run.page);
    return true;
  }
}
