/**
 * Jev's loop toward Claude's goal: observe, choose, execute. It stops; it never claims success.
 * The loop returns to Claude only when it cannot continue on its own. The task's verify() decides success.
 */

import type { Recorder } from "../core/metrics.ts";
import {
  type Action,
  type Decision,
  type HistoryEntry,
  type Item,
  type Page,
  type Plan,
  type Policy,
  StalePage,
} from "../core/types.ts";
import type { SiteMemory } from "../storage/memory.ts";
import { Attempt } from "./attempt.ts";
import { Checklist } from "./checklist.ts";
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
  NEEDS_PLAN,
  NEEDS_VALUE,
  PLAN_INVALID,
  READ_ONLY,
  REPEATED_CLICK,
  STUCK,
  UNCERTAIN,
} from "./outcomes.ts";
import { type ReadOnly, refusal } from "./readonly.ts";
import { Recovery } from "./recovery.ts";
import { NoEffectClicks } from "./repeat.ts";
import { SelfVerify } from "./self-verify.ts";
import { credentialRefusal, markForGuard, mismatch, ValueGuard } from "./value-guard.ts";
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
  /**
   * Executes checklist-owned read-only scans such as compare/collect, never an arbitrary browser mutation.
   * `completed` is false when the scan stopped before the end of the list, so its best/collected
   * result covers only part of the list and must not mark the item done.
   */
  runChecklistAction?: (
    item: Item,
    page: Page,
  ) => Promise<{ page: Page; completed: boolean; stopped?: string; detail?: string }>;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("Session aborted by shutdown");
}

/** What the steps of one attempt share. */
interface Loop {
  run: Attempt;
  checklist: Checklist | null;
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
    if (checklist) {
      checklist.evaluate(run.page);
      const expectsDoneCheck = Boolean(mismatch(run.page, plan.values ?? []));
      if (checklist.allDone() && !expectsDoneCheck) {
        return run.finish(GOAL_REPORTED, "every checklist item is done", { checklist: checklist.report() });
      }
      const checklistStop = checklist.stop();
      if (checklistStop) {
        checklist.setStop(checklistStop);
        await suggestExemptions(loop);
        return run.finish(STUCK, checklistStop, { checklist: checklist.report(checklistStop) });
      }
      checklist.noteIteration();
    }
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
      if (stopped) {
        if (checklist) {
          checklist.setStop(stop[1]);
          await suggestExemptions(loop);
          stopped.checklist = checklist.report(stop[1]);
        }
        return stopped;
      }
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
  const advanced = await advanceChecklist(loop);
  throwIfAborted(options.signal);
  if (advanced.ended) return advanced.ended;
  if (advanced.restart) return null;
  const checklist = loop.checklist;
  const focusedItem = checklist?.items.find((item) => item.id === advanced.focus);
  if (focusedItem?.kind === "read" && checklist) {
    const reason = `checklist item "${focusedItem.id}" needs the host to read the page with browser_read`;
    return run.finish(ESCALATE, reason, {
      checklist: checklist.report(),
      pending_items: [focusedItem.id],
    });
  }
  if (focusedItem && (focusedItem.kind === "compare" || focusedItem.kind === "collect") && options.runChecklistAction) {
    const scanned = await options.runChecklistAction(focusedItem, run.page);
    run.page = scanned.page;
    throwIfAborted(options.signal);
    run.onChange(run.page);
    if (!scanned.completed) {
      const reason =
        scanned.detail ??
        `checklist scan for item "${focusedItem.id}" stopped at ${scanned.stopped ?? "limit"} before the end of the list; call browser_do again to resume it from where it stopped`;
      checklist?.setStop(reason);
      run.recorder.event("checklist_scan", {
        attempt,
        item: focusedItem.id,
        kind: focusedItem.kind,
        completed: false,
        stopped: scanned.stopped ?? null,
      });
      return run.finish(STUCK, reason);
    }
    checklist?.completeScan(focusedItem.id);
    run.recorder.event("checklist_scan", {
      attempt,
      item: focusedItem.id,
      kind: focusedItem.kind,
      completed: true,
    });
    return null;
  }
  run.decisions += 1;
  options.onDecision?.(run.decisions);
  const known = options.memory?.hints(run.page.url) ?? [];
  const lessons = options.memory?.lessons(run.page.url) ?? [];
  if (known.length) recorder.event("known_offered", { attempt, count: known.length });
  const shown =
    known.length || lessons.length
      ? { ...run.page, ...(known.length ? { known } : {}), ...(lessons.length ? { lessons } : {}) }
      : run.page;
  const active = loop.checklist
    ? {
        ...run.activePlan(),
        marks: loop.checklist.marks(),
        focus: advanced.focus,
        ask_done: loop.checklist.askDone(advanced.focus),
      }
    : run.activePlan();
  const decision = await run.policy.choose(markForGuard(shown, run.plan.values ?? []), active, history);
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

/**
 * Marks the checklist against the page, then decides what to advance: a person or the host agent takes a ready item
 * of theirs, one ready item needs no question, and otherwise Jev picks one before the operation is asked.
 */
async function advanceChecklist(
  loop: Loop,
): Promise<{ focus: string | null; ended: AgentResult | null; restart?: boolean }> {
  const { run, checklist, options } = loop;
  if (!checklist) return { focus: null, ended: null };
  checklist.evaluate(run.page);
  if (checklist.allDone()) return { focus: null, ended: null };
  const host = checklist.readyBy("host");
  if (host) {
    return {
      focus: null,
      ended: run.finish(ESCALATE, `checklist item "${host.id}" is for the host agent: ${host.what}`, {
        checklist: checklist.report(),
        pending_items: [host.id],
      }),
    };
  }
  const human = checklist.readyBy("human");
  if (human) {
    return {
      focus: null,
      ended: run.finish(NEEDS_HUMAN, `a person must do checklist item "${human.id}": ${human.what}`, {
        checklist: checklist.report(),
        pending_items: [human.id],
      }),
    };
  }
  const read = checklist.readyItems().find((item) => item.kind === "read");
  if (read) {
    return {
      focus: null,
      ended: run.finish(ESCALATE, `checklist item "${read.id}" needs the host to read the page with browser_read`, {
        checklist: checklist.report(),
      }),
    };
  }
  const ready = checklist.readyItems();
  if (ready.length === 1) {
    checklist.noteFocus(ready[0].id);
    return { focus: ready[0].id, ended: null };
  }

  let picked: string | null = null;
  if (run.policy.pickItem) {
    run.decisions += 1;
    options.onDecision?.(run.decisions);
    const asking = { ...run.activePlan(), marks: checklist.marks(), focus: null };
    const answer = await run.policy.pickItem(run.page, asking);
    throwIfAborted(options.signal);
    run.flushCalls();
    const fresh = await run.browser.fresh(run.page);
    run.recorder.event("pick_item", {
      attempt: run.number,
      item: answer.id,
      confidence: answer.confidence,
      kept: fresh,
    });
    if (!fresh) {
      // Discard the stale answer and restart from a fresh page and a fresh readiness calculation.
      run.page = await run.browser.observe();
      checklist.evaluate(run.page);
      run.onChange(run.page);
      return { focus: null, ended: null, restart: true };
    }
    picked = answer.id;
  } else {
    picked = checklist.firstOpen()?.id ?? null;
  }

  if (ready.length && picked && !ready.some((item) => item.id === picked)) picked = ready[0].id;
  if (ready.length && !picked) {
    const reason = "Jev found no ready checklist item it could advance from this page";
    checklist.setStop(reason);
    await suggestExemptions(loop);
    return { focus: null, ended: run.finish(STUCK, reason, { checklist: checklist.report(reason) }) };
  }
  if (!ready.length) {
    checklist.noteNoReadyPick();
    const waiting = checklist.waitingItems()[0] ?? checklist.firstOpen();
    if (waiting) {
      const unmet = checklist.unmetOf(waiting.id);
      run.tacticalHints.push(
        `Checklist item "${waiting.id}" is waiting on ${unmet.join(" and ")}. Do not perform the waiting item; use this turn only to find a safe, observed way to satisfy one of its listed prerequisites.`,
      );
      picked = waiting.id;
    }
  }
  if (picked && !checklist.openItems().some((item) => item.id === picked)) picked = checklist.firstOpen()?.id ?? null;
  if (!picked) {
    if (!checklist.openItems().length) return { focus: null, ended: null };
    const reason = "no checklist item can be advanced from this page";
    checklist.setStop(reason);
    await suggestExemptions(loop);
    return { focus: null, ended: run.finish(STUCK, reason, { checklist: checklist.report(reason) }) };
  }
  checklist.noteFocus(picked);
  return { focus: picked, ended: null };
}

/** Exemption judgments are evidence for the host only; policy failures cannot alter the run's terminal decision. */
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
  applyItemVerdicts(loop, decision.itemVerdicts);
  if (decision.operation === "DONE") {
    const rejected = await loop.selfVerify.rejectsDone();
    throwIfAborted(options.signal);
    if (rejected) {
      const exhausted = loop.selfVerify.exhaustedReason();
      if (!exhausted) return null;
      if (loop.checklist) {
        loop.checklist.setStop(exhausted);
        await suggestExemptions(loop);
        return run.finish(STUCK, exhausted, { checklist: loop.checklist.report(exhausted) });
      }
      return run.finish(STUCK, exhausted);
    }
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
  const verdicts = decision.itemVerdicts;
  const missing = missingValue(decision, run.page, run.plan.values ?? []);
  if (missing) {
    run.recorder.event("needs_value", {
      attempt: run.number,
      fields: missing.fields.length,
    });
    return run.finish(NEEDS_VALUE, missing.detail, {
      ...(missing.fields[0] ? { field: missing.fields[0] } : {}),
      fields: missing.fields,
    });
  }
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
  // While an enumeration scan (collect/compare) is still open, do not commit: choosing/submitting
  // from a partial list is how a wrong entry gets acted on before the scan has seen every row.
  const openScan = loop.checklist?.openItems().find((item) => item.kind === "collect" || item.kind === "compare");
  if (
    openScan &&
    action.kind === "click" &&
    /\b(choose|submit|send|pay|checkout|buy|order|delete|remove|subscribe)\b/i.test(action.label ?? "")
  ) {
    const detail =
      `Refused "${action.label}" while enumeration item "${openScan.id}" is not done: ` +
      `finish the scan (collect/compare) before committing to an entry.`;
    recorder.event("scan_guard", { attempt, kind: "scan", target: action.label, refused: true });
    run.tacticalHints.push(detail);
    history.push({
      step: history.length + 1,
      attempt,
      kind: "verify",
      operation: "SCAN_GUARD",
      action: detail,
      text: null,
      url: run.page.url,
      page_changed: true,
    });
    run.onChange(run.page);
    return null;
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
  applyItemVerdicts(loop, verdicts);
  loop.checklist?.evaluate(run.page);
  // Asked only when it matters: a click that left the page as it was.
  const ran = history[history.length - 1];
  const sent = chosen.kind === "click" && !ran.page_changed && Boolean(await browser.sentRequest?.());
  throwIfAborted(options.signal);
  noEffect.note(chosen, ran, before, sent);
  return null;
}

/** Applies Jev's `done_<id>` answers and records them, so a run log shows how each item was judged. */
function applyItemVerdicts(loop: Loop, verdicts: Decision["itemVerdicts"]): void {
  if (!loop.checklist || !verdicts?.size) return;
  loop.checklist.applyVerdicts(verdicts);
  loop.run.recorder.event("item_verdicts", {
    attempt: loop.run.number,
    verdicts: Object.fromEntries(verdicts),
  });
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
