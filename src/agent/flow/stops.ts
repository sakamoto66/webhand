/** The boxes ahead of a step: E evaluate, RET done, CS and S stop conditions, VR recovery, EX exemptions. */

import { stopReason } from "../guards.ts";
import type { Budget } from "../outcomes.ts";
import { type AgentResult, GOAL_REPORTED, STUCK } from "../outcomes.ts";
import { mismatch } from "../value-guard.ts";
import { type Loop, throwIfAborted } from "./context.ts";

/** E: judges the items written as predicates against the page. */
export function evaluateItems({ run, checklist }: Loop): void {
  checklist?.evaluate(run.page);
}

/** L → RET: every item is done and no number differs from the plan's value. */
export function returnIfDone({ run, checklist }: Loop): AgentResult | null {
  if (!checklist) return null;
  const expectsDoneCheck = Boolean(mismatch(run.page, run.plan.values ?? []));
  if (!checklist.allDone() || expectsDoneCheck) return null;
  return run.finish(GOAL_REPORTED, "every checklist item is done", { checklist: checklist.report() });
}

/** EX: exemption judgments are evidence for the host only; policy failures cannot alter the run's terminal decision. */
async function suggestExemptions(loop: Loop): Promise<void> {
  const { run, checklist } = loop;
  if (!checklist?.openItems().length || !run.policy.suggestExemptions) return;
  try {
    const plan = { ...run.activePlan(), marks: checklist.marks() };
    const suggestions = await run.policy.suggestExemptions(
      run.page,
      plan,
      checklist.openItems().map((item) => item.id),
    );
    run.throwIfAborted();
    run.flushCalls();
    checklist.setExemptionSuggestions(suggestions);
  } catch (error) {
    run.throwIfAborted();
    run.recorder.event("exemption_suggestion_failed", {
      attempt: run.number,
      reason: error instanceof Error ? error.message : String(error),
    });
    run.flushCalls();
  }
}

/** EX → RH2: the attempt is stuck on its checklist, reported with what Jev thinks could be excused. */
export async function stopWithExemptions(loop: Loop, reason: string): Promise<AgentResult> {
  const { run, checklist } = loop;
  if (!checklist) return run.finish(STUCK, reason);
  checklist.setStop(reason);
  await suggestExemptions(loop);
  return run.finish(STUCK, reason, { checklist: checklist.report(reason) });
}

/** CS: the checklist's own stop conditions. Counts the iteration when none applies. */
export async function stopByChecklist(loop: Loop): Promise<AgentResult | null> {
  const { checklist } = loop;
  if (!checklist) return null;
  const reason = checklist.stop();
  if (reason) return stopWithExemptions(loop, reason);
  checklist.noteIteration();
  return null;
}

/** VR: a stop of the attempt, after Vision and a tactical recovery had their turn. "retry" goes back to E. */
async function recoverFromStop(loop: Loop, stop: [string, string]): Promise<AgentResult | "retry"> {
  const { run, checklist, options } = loop;
  if (stop[0] === STUCK && loop.vision.canTry(run)) {
    const visual = await loop.vision.tryLocateAndAct(run, {
      readOnly: options.readOnly,
      memory: options.memory,
      screenshots: options.screenshots,
    });
    throwIfAborted(options.signal);
    if (visual.result) return visual.result;
    if (visual.handled) return "retry";
  }
  const stopped = await loop.recovery.stopOrRecover(...stop);
  throwIfAborted(options.signal);
  if (!stopped) return "retry";
  if (checklist) {
    checklist.setStop(stop[1]);
    await suggestExemptions(loop);
    stopped.checklist = checklist.report(stop[1]);
  }
  return stopped;
}

/** S: the stop conditions of every attempt (budget, no change, repeats). Null when none applies. */
export async function stopByAttempt(loop: Loop, budget: Budget): Promise<AgentResult | "retry" | null> {
  const { run } = loop;
  const stop = stopReason(run.history, run.page, run.number, budget, run.decisions);
  return stop ? recoverFromStop(loop, stop) : null;
}
