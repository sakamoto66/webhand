/**
 * Jev's loop toward Claude's goal: observe, choose, execute. It stops; it never claims success.
 * The loop returns to Claude only when it cannot continue on its own. The task's verify() decides success.
 * The boxes of the flow chart are in `flow/`.
 */

import type { Recorder } from "../core/metrics.ts";
import { type Action, type Decision, type Plan, type Policy, StalePage } from "../core/types.ts";
import { Attempt } from "./attempt.ts";
import { Checklist } from "./checklist.ts";
import { DeadEnd } from "./dead-end.ts";
import { Decline } from "./decline.ts";
import { captureScreenshot, checkPage, execute, noteDropped, noteRefused } from "./execute.ts";
import { askJev, handReadItem, runScan, scanFor } from "./flow/ask.ts";
import { type Loop, type RunOptions, throwIfAborted } from "./flow/context.ts";
import { followDecision } from "./flow/decide.ts";
import { advanceChecklist } from "./flow/focus.ts";
import { evaluateItems, returnIfDone, stopByAttempt, stopByChecklist } from "./flow/stops.ts";
import { executed } from "./guards.ts";
import {
  type Actor,
  type AgentResult,
  ATTEMPT_BUDGET,
  BLOCKED,
  Budget,
  CHECKED_OUTCOMES,
  ESCALATE,
  GOAL_REPORTED,
  JEV_FAILED,
  NEEDS_HUMAN,
  NEEDS_PLAN,
  NEEDS_VALUE,
  PLAN_INVALID,
  READ_ONLY,
  STUCK,
  UNCERTAIN,
} from "./outcomes.ts";
import { Recovery } from "./recovery.ts";
import { NoEffectClicks } from "./repeat.ts";
import { SelfVerify } from "./self-verify.ts";
import { ValueGuard } from "./value-guard.ts";
import { VisionFallback } from "./vision-fallback.ts";

export {
  type Actor,
  type AgentResult,
  ATTEMPT_BUDGET,
  BLOCKED,
  Budget,
  CHECKED_OUTCOMES,
  captureScreenshot,
  checkPage,
  ESCALATE,
  execute,
  executed,
  GOAL_REPORTED,
  JEV_FAILED,
  NEEDS_HUMAN,
  NEEDS_PLAN,
  NEEDS_VALUE,
  PLAN_INVALID,
  READ_ONLY,
  STUCK,
  UNCERTAIN,
};

/** Runs one attempt until an outcome above. history is extended in place. */
export async function runAgent(
  browser: Actor,
  policy: Policy,
  plan: Plan,
  recorder: Recorder,
  budget: Budget = new Budget(),
  options: RunOptions = {},
): Promise<AgentResult> {
  const history = options.history ?? [];
  const onChange = options.onChange ?? (() => {});
  const decisions = options.decisions ?? 0;
  const started = performance.now();
  throwIfAborted(options.signal);
  const page = options.page || (await browser.observe());
  throwIfAborted(options.signal);
  const checklist = plan.items?.length ? new Checklist(plan) : null;
  const run = new Attempt({
    browser,
    policy,
    plan,
    recorder,
    history,
    onChange,
    page,
    decisions,
    started,
    signal: options.signal,
    checklist,
  });
  const loop: Loop = {
    run,
    checklist,
    recovery: new Recovery(run),
    selfVerify: new SelfVerify(run, checklist),
    values: new ValueGuard(run),
    decline: new Decline(run),
    deadEnd: new DeadEnd(run),
    noEffect: new NoEffectClicks(),
    vision: new VisionFallback(),
    options,
  };

  while (true) {
    throwIfAborted(options.signal);
    evaluateItems(loop);
    const ended = returnIfDone(loop) ?? (await stopByChecklist(loop));
    if (ended) return ended;
    const stopped = await stopByAttempt(loop, budget);
    if (stopped === "retry") continue;
    if (stopped) return stopped;
    run.decision = null;
    const executedBefore = history.length;
    try {
      const result = await step(loop);
      if (result) return result;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (error instanceof StalePage) {
        await noteStale(run, error, executedBefore);
        continue;
      }
      const failed = run.failure(error);
      if (failed) return failed;
      throw error;
    } finally {
      run.flushCalls();
    }
  }
}

/** One step: the item to advance, then a scan of its list, or Jev's choice and what follows it. */
async function step(loop: Loop): Promise<AgentResult | null> {
  const { run, options } = loop;
  if (!(await run.browser.fresh(run.page))) run.page = await run.browser.observe();
  throwIfAborted(options.signal);
  const advanced = await advanceChecklist(loop);
  throwIfAborted(options.signal);
  if (advanced.ended) return advanced.ended;
  if (advanced.restart) return null;
  const item = loop.checklist?.items.find((candidate) => candidate.id === advanced.focus);
  const handed = handReadItem(loop, item);
  if (handed) return handed;
  const scan = scanFor(item, options);
  if (scan) return runScan(loop, scan);
  return followDecision(loop, await askJev(loop, advanced.focus));
}

/** The page changed under the step: observes it again and logs what was not done. */
async function noteStale(run: Attempt, error: StalePage, executedBefore: number): Promise<void> {
  const observed = run.page;
  run.page = await run.browser.observe();
  const { decision, recorder, history, number: attempt } = run;
  // Only a refused action is noted. A step that ran is already in history, whatever failed after it.
  if (history.length === executedBefore) {
    if (decision?.action) {
      noteRefused(recorder, history, decision as Decision & { action: Action }, error, observed, run.page, attempt);
    } else {
      noteDropped(recorder, attempt, decision?.operation ?? null, error.message);
    }
  }
  run.onChange(run.page);
}
