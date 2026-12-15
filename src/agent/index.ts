/**
 * Jev's loop toward Claude's goal: observe, choose, execute. It stops; it never claims success.
 * The loop returns to Claude only when it cannot continue on its own. The task's verify() decides success.
 */

import type { Recorder } from "../core/metrics.ts";
import {
  type Action,
  type Decision,
  type HistoryEntry,
  type Page,
  type Plan,
  type Policy,
  StalePage,
} from "../core/types.ts";
import type { SiteMemory } from "../storage/memory.ts";
import { Attempt } from "./attempt.ts";
import { DeadEnd } from "./dead-end.ts";
import { Decline } from "./decline.ts";
import {
  captureScreenshot,
  checkPage,
  execute,
  intoView,
  noteDropped,
  noteNotVisible,
  noteRefused,
  type OnChange,
} from "./execute.ts";
import { executed, missingValue, stopReason } from "./guards.ts";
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
  NEEDS_VALUE,
  READ_ONLY,
  REPEATED_CLICK,
  STUCK,
  UNCERTAIN,
} from "./outcomes.ts";
import { type ReadOnly, refusal } from "./readonly.ts";
import { Recovery } from "./recovery.ts";
import { NoEffectClicks } from "./repeat.ts";
import { SelfVerify } from "./self-verify.ts";
import { credentialRefusal, markForGuard, ValueGuard } from "./value-guard.ts";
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
  NEEDS_VALUE,
  READ_ONLY,
  STUCK,
  UNCERTAIN,
};

const TERMINAL_OUTCOMES: Record<string, string> = {
  DONE: GOAL_REPORTED,
  NEEDS_HUMAN,
  ESCALATE,
};

interface RunOptions {
  history?: HistoryEntry[];
  page?: Page | null;
  decisions?: number;
  onChange?: OnChange;
  onDecision?: (count: number) => void;
  memory?: SiteMemory;
  /** A read-only session: an action it refuses ends the attempt as READ_ONLY, before anything runs. */
  readOnly?: ReadOnly | null;
  screenshots?: boolean;
  /** Optional abort signal used to interrupt the agent loop cleanly on MCP shutdown. */
  signal?: AbortSignal;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("Session aborted by shutdown");
}

/** What the steps of one attempt share. */
interface Loop {
  run: Attempt;
  recovery: Recovery;
  selfVerify: SelfVerify;
  values: ValueGuard;
  decline: Decline;
  deadEnd: DeadEnd;
  noEffect: NoEffectClicks;
  vision: VisionFallback;
  options: RunOptions;
}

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
  });
  const loop: Loop = {
    run,
    recovery: new Recovery(run),
    selfVerify: new SelfVerify(run),
    values: new ValueGuard(run),
    decline: new Decline(run),
    deadEnd: new DeadEnd(run),
    noEffect: new NoEffectClicks(),
    vision: new VisionFallback(),
    options,
  };

  while (true) {
    throwIfAborted(options.signal);
    const stop = stopReason(history, run.page, run.number, budget, run.decisions);
    if (stop) {
      if (stop[0] === STUCK && loop.vision.canTry(run)) {
        const visual = await loop.vision.tryLocateAndAct(run, {
          readOnly: options.readOnly,
          memory: options.memory,
          screenshots: options.screenshots,
        });
        throwIfAborted(options.signal);
        if (visual.result) return visual.result;
        if (visual.handled) continue;
      }
      const stopped = await loop.recovery.stopOrRecover(...stop);
      throwIfAborted(options.signal);
      if (stopped) return stopped;
      continue;
    }
    run.decision = null;
    const executedBefore = history.length;
    try {
      const ended = await step(loop);
      if (ended) return ended;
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

/** Asks Jev once and does what it chose. A result ends the attempt; null goes on. */
async function step(loop: Loop): Promise<AgentResult | null> {
  const { run, options } = loop;
  const { browser, recorder, history, number: attempt } = run;
  if (!(await browser.fresh(run.page))) run.page = await browser.observe();
  throwIfAborted(options.signal);
  run.decisions += 1;
  options.onDecision?.(run.decisions);
  const known = options.memory?.hints(run.page.url) ?? [];
  const lessons = options.memory?.lessons(run.page.url) ?? [];
  if (known.length) recorder.event("known_offered", { attempt, count: known.length });
  const shown =
    known.length || lessons.length
      ? { ...run.page, ...(known.length ? { known } : {}), ...(lessons.length ? { lessons } : {}) }
      : run.page;
  const decision = await run.policy.choose(markForGuard(shown, run.plan.values ?? []), run.activePlan(), history);
  throwIfAborted(options.signal);
  run.decision = decision;
  run.flushCalls();
  if (decision.operation === "NOT_VISIBLE") {
    if (loop.vision.canTry(run)) {
      const visual = await loop.vision.tryLocateAndAct(run, {
        readOnly: options.readOnly,
        memory: options.memory,
        wanted: decision.wanted,
        screenshots: options.screenshots,
      });
      throwIfAborted(options.signal);
      if (visual.result) return visual.result;
      if (visual.handled) return null;
    }
    await noteNotVisible(browser, recorder, history, run.page, decision, attempt);
    throwIfAborted(options.signal);
    run.page = await browser.observe();
    throwIfAborted(options.signal);
    run.onChange(run.page);
    return null;
  }
  if (decision.action === null) return conclude(loop, decision);
  return perform(loop, decision);
}

/** A choice without an action: DONE, a request to Claude, or nothing to do. */
async function conclude(loop: Loop, decision: Decision): Promise<AgentResult | null> {
  const { run, options } = loop;
  if (!(await run.browser.fresh(run.page))) {
    throwIfAborted(options.signal);
    // The parts are asked for again, for the log only: a browser that cannot name them, or a failure, leaves them out.
    const changed = await run.browser.staleParts?.(run.page).catch(() => undefined);
    throwIfAborted(options.signal);
    noteDropped(run.recorder, run.number, decision.operation, "page changed after the choice", changed);
    return null;
  }
  throwIfAborted(options.signal);
  if (decision.operation === "DONE") {
    const rejected = await loop.selfVerify.rejectsDone();
    throwIfAborted(options.signal);
    if (rejected) return null;
  }
  if (decision.operation === "BLOCKED") {
    const left = await loop.deadEnd.leaves();
    throwIfAborted(options.signal);
    if (left) return null;
  }
  if (decision.operation === ESCALATE) {
    const declined = await loop.decline.choose();
    throwIfAborted(options.signal);
    if (declined) return perform(loop, declined);
  }
  throwIfAborted(options.signal);
  return run.finish(TERMINAL_OUTCOMES[decision.operation] ?? BLOCKED, `Jev chose ${decision.operation}`);
}

/** Runs the chosen action, unless the plan, the session, its values, or an earlier click that did nothing forbids it. */
async function perform(loop: Loop, chosenDecision: Decision): Promise<AgentResult | null> {
  const { run, noEffect, options } = loop;
  const { browser, policy, plan, recorder, history, number: attempt } = run;
  let decision = chosenDecision;
  const action = decision.action as Action;
  const missing = missingValue(decision);
  if (missing) return run.finish(NEEDS_VALUE, missing.detail, { field: missing.field });
  const refused = options.readOnly ? refusal(action, options.readOnly) : null;
  if (refused) {
    recorder.event("read_only_refused", { attempt, kind: action.kind, target: action.label });
    return run.finish(READ_ONLY, `read-only: ${refused}`);
  }
  if (noEffect.repeats(action, run.page)) {
    recorder.event("repeat_refused", { attempt, target: action.label });
    return loop.recovery.stopOrRecover(STUCK, REPEATED_CLICK);
  }
  const guarded = loop.values.check(decision);
  if (guarded) return guarded === "refused" ? null : guarded;
  const credential = credentialRefusal(action, plan);
  if (credential) {
    recorder.event("value_guard", { attempt, kind: "credential", target: action.label, refused: true });
    return run.finish(NEEDS_HUMAN, credential.detail);
  }
  if (action.offscreen) {
    const moved = await intoView(browser, run.page, decision, recorder, attempt);
    throwIfAborted(options.signal);
    run.page = moved.page;
    decision = moved.decision;
    run.decision = decision;
  }
  const chosen = decision.action as Action;
  throwIfAborted(options.signal);
  const before = run.page;
  run.page = await execute(browser, run.page, decision, history, recorder, {
    decidedBy: policy.name,
    attempt,
    onChange: run.onChange,
    values: [...plan.values, ...(plan.files ?? [])],
    memory: options.memory,
    screenshots: options.screenshots,
  });
  throwIfAborted(options.signal);
  // Asked only when it matters: a click that left the page as it was.
  const ran = history[history.length - 1];
  const sent = chosen.kind === "click" && !ran.page_changed && Boolean(await browser.sentRequest?.());
  throwIfAborted(options.signal);
  noEffect.note(chosen, ran, before, sent);
  return null;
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
