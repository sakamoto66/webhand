/** D: what follows Jev's choice — VZ Vision, V verify DONE, DE dead end, DC decline, or the guarded action. */

import type { Decision } from "../../core/types.ts";
import { noteDropped, noteNotVisible } from "../execute.ts";
import { type AgentResult, BLOCKED, ESCALATE, GOAL_REPORTED, NEEDS_HUMAN } from "../outcomes.ts";
import { type Loop, throwIfAborted } from "./context.ts";
import { applyItemVerdicts, perform } from "./perform.ts";
import { stopWithExemptions } from "./stops.ts";

const TERMINAL_OUTCOMES: Record<string, string> = {
  DONE: GOAL_REPORTED,
  NEEDS_HUMAN,
  ESCALATE,
};

/** VZ: the element was not listed. Vision looks for it; failing that, the miss is noted and the page observed again. */
async function locateByVision(loop: Loop, decision: Decision): Promise<AgentResult | null> {
  const { run, options } = loop;
  const { browser, recorder, history, number: attempt } = run;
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

/** A terminal choice on a page that changed is dropped, not acted on. */
async function dropIfStale({ run, options }: Loop, decision: Decision): Promise<boolean> {
  if (await run.browser.fresh(run.page)) return false;
  throwIfAborted(options.signal);
  // The parts are asked for again, for the log only: a browser that cannot name them, or a failure, leaves them out.
  const changed = await run.browser.staleParts?.(run.page).catch(() => undefined);
  throwIfAborted(options.signal);
  noteDropped(run.recorder, run.number, decision.operation, "page changed after the choice", changed);
  return true;
}

/** V: DONE stands, unless items or numbers are unmet. "retry" goes back to E; a result ends the attempt. */
async function verifyDone(loop: Loop): Promise<AgentResult | "retry" | null> {
  const rejected = await loop.selfVerify.rejectsDone();
  throwIfAborted(loop.options.signal);
  if (!rejected) return null;
  const exhausted = loop.selfVerify.exhaustedReason();
  if (!exhausted) return "retry";
  return stopWithExemptions(loop, exhausted);
}

/** DE: true when another way into a page with nothing to operate was opened. */
async function leaveDeadEnd(loop: Loop): Promise<boolean> {
  const left = await loop.deadEnd.leaves();
  throwIfAborted(loop.options.signal);
  return left;
}

/** DC: the click that declines a step the goal does not ask for, or null. */
async function findDecline(loop: Loop): Promise<Decision | null> {
  const declined = await loop.decline.choose();
  throwIfAborted(loop.options.signal);
  return declined;
}

/** A choice without an action: DONE, a request to Claude, or nothing to do. */
async function conclude(loop: Loop, decision: Decision): Promise<AgentResult | null> {
  const { run, options } = loop;
  if (await dropIfStale(loop, decision)) return null;
  throwIfAborted(options.signal);
  applyItemVerdicts(loop, decision.itemVerdicts);
  if (decision.operation === "DONE") {
    const verified = await verifyDone(loop);
    if (verified) return verified === "retry" ? null : verified;
  }
  if (decision.operation === "BLOCKED" && (await leaveDeadEnd(loop))) return null;
  if (decision.operation === ESCALATE) {
    const declined = await findDecline(loop);
    if (declined) return perform(loop, declined);
  }
  throwIfAborted(options.signal);
  return run.finish(TERMINAL_OUTCOMES[decision.operation] ?? BLOCKED, `Jev chose ${decision.operation}`);
}

/** D. */
export async function followDecision(loop: Loop, decision: Decision): Promise<AgentResult | null> {
  if (decision.operation === "NOT_VISIBLE") return locateByVision(loop, decision);
  if (decision.action === null) return conclude(loop, decision);
  return perform(loop, decision);
}
