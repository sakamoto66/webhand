/**
 * Completion is checked against the page before a DONE reaches Claude: deterministic state predicates
 * (`field:`, `checked:`, `count:`, `url:`, `title:`, `text:`, `no-text:` expectations, plus the numeric
 * mismatch behind ValueGuard) are evaluated in code first, and only the remaining bare claims go to Jev.
 * A claim Jev cannot judge is unknown and never rejects on its own; a failed predicate always does.
 */

import { type Expectation, evaluate, parseExpectation } from "../check/index.ts";
import { CLAIM_MET, CLAIM_NOT_MET } from "../policies/prompts.ts";
import type { Attempt } from "./attempt.ts";
import type { Checklist } from "./checklist.ts";
import { labelKey, mismatch } from "./value-guard.ts";

/** Max self-verification rejections per attempt before letting GOAL_REPORTED reach Claude. */
const MAX_SELF_VERIFY_REJECTIONS = 2;

export class SelfVerify {
  private rejections = 0;
  private readonly run: Attempt;
  private readonly checklist: Checklist | null;

  constructor(run: Attempt, checklist: Checklist | null = null) {
    this.run = run;
    this.checklist = checklist;
  }

  /** True when expectations are unmet: they are added to the history and the instructions, and the attempt goes on. */
  async rejectsDone(): Promise<boolean> {
    const run = this.run;
    const { plan, policy } = run;
    if (this.rejections >= MAX_SELF_VERIFY_REJECTIONS) return false;
    const expects = plan.expects ?? [];

    const unmet: string[] = [];
    let met = 0;
    let unknown = 0;
    const jevClaims: string[] = [];
    const coveredFields = new Set<string>();
    for (const raw of expects) {
      let parsed: Expectation;
      try {
        parsed = parseExpectation(raw);
      } catch {
        jevClaims.push(raw);
        continue;
      }
      const outcome = evaluate(run.page, parsed);
      if (outcome.verdict === "PASS") {
        met++;
        if (parsed.kind === "field") coveredFields.add(labelKey(parsed.subject));
      } else if (outcome.verdict === "FAIL") {
        unmet.push(`${raw} (${outcome.evidence})`);
        if (parsed.kind === "field") coveredFields.add(labelKey(parsed.subject));
      } else {
        unknown++;
      }
    }

    // The numeric mismatch behind ValueGuard, as a completion predicate: a plan value the page shows
    // differently is unmet even when the only expectation is a bare display claim such as "Order placed".
    const found = mismatch(run.page, plan.values ?? []);
    const mismatchUnmet =
      found && !coveredFields.has(labelKey(found.label))
        ? `"${found.label}" shows ${found.shown}, but the plan's value is ${found.wanted}`
        : null;
    if (mismatchUnmet) unmet.push(mismatchUnmet);

    // A checklist item with evidence against it rejects as a predicate does; an unknown item does not.
    const itemUnmet = this.checklist?.unmetForDone() ?? [];
    for (const reason of itemUnmet) unmet.push(reason);

    if (!expects.length && !mismatchUnmet && !itemUnmet.length) return false;

    if (!unmet.length && jevClaims.length && policy.verifyClaims) {
      const verdicts = await policy.verifyClaims(run.page, run.activePlan(), jevClaims);
      run.throwIfAborted();
      run.flushCalls();
      for (const claim of jevClaims) {
        const verdict = verdicts.get(claim);
        if (verdict === CLAIM_MET) met++;
        else if (verdict === CLAIM_NOT_MET) unmet.push(claim);
        else unknown++;
      }
    }

    run.recorder.event("self_verify", {
      attempt: run.number,
      met,
      unmet: unmet.length,
      unknown,
      ...(itemUnmet.length ? { items_unmet: itemUnmet.length } : {}),
    });
    if (!unmet.length) return false;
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
