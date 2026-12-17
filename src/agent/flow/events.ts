/**
 * The loop of one attempt as events. A decision names the next event (`next`); the table gives each event its box.
 * A handler returns the next event or the attempt's result. The loop runs the table until a result.
 */

import type { Action, Decision } from "../../core/types.ts";
import { StalePage } from "../../core/types.ts";
import type { Attempt } from "../attempt.ts";
import { noteDropped, noteRefused } from "../execute.ts";
import type { AgentResult, Budget } from "../outcomes.ts";
import { askJev, handReadItem, runScan } from "./ask.ts";
import { type Loop, throwIfAborted } from "./context.ts";
import {
  type ChoiceEvent,
  concludeBlocked,
  concludeDone,
  concludeEscalate,
  concludeNeedsHuman,
  concludeNothing,
  decideChoice,
  locateByVision,
  settleNoAction,
} from "./decide.ts";
import { decideFocus, type FocusAction, handOver, pickByJev } from "./focus.ts";
import { perform } from "./perform.ts";
import { type BeforeStep, decideBeforeStep, recoverFromStop, returnDone, stopWithExemptions } from "./stops.ts";

/** What happens next: the head of the loop (B), a decision before the step, or one the step's item decided. */
type LoopEvent = { next: "before_step" } | BeforeStep | FocusAction | ChoiceEvent;

/** An event to go on with, or the result that ends the attempt. */
type Handled = LoopEvent | AgentResult;

type Handlers = {
  [K in LoopEvent["next"]]: (
    loop: Loop,
    event: Extract<LoopEvent, { next: K }>,
    budget: Budget,
  ) => Handled | Promise<Handled>;
};

const BEFORE_STEP: LoopEvent = { next: "before_step" };

/** A step that ended without a result goes back to the head of the loop. */
const orBeforeStep = (result: AgentResult | LoopEvent | null): Handled => result ?? BEFORE_STEP;

const handlers: Handlers = {
  // B: E, L, CS and S decide.
  before_step: (loop, _event, budget) => {
    throwIfAborted(loop.options.signal);
    return decideBeforeStep(loop, budget);
  },
  done: (loop) => returnDone(loop),
  stop_checklist: (loop, event) => stopWithExemptions(loop, event.reason),
  stop_attempt: async (loop, event) => {
    const ended = await recoverFromStop(loop, event.stop);
    return ended === "retry" ? BEFORE_STEP : ended;
  },
  // The step: what it does is guarded against a page that changed under it.
  step: (loop, _event, budget) => guardedStep(loop, budget),
  // F: the item to work on.
  pick_item: async (loop) => {
    const picked = await pickByJev(loop);
    throwIfAborted(loop.options.signal);
    return decideFocus(loop, picked);
  },
  hand_to_host: (loop, event) => orBeforeStep(handOver(loop, event)),
  hand_to_human: (loop, event) => orBeforeStep(handOver(loop, event)),
  read_ready: (loop, event) => orBeforeStep(handOver(loop, event)),
  read_focus: async (loop, event) => orBeforeStep(await handReadItem(loop, event.item)),
  stop: (loop, event) => stopWithExemptions(loop, event.reason),
  scan: async (loop, event) => orBeforeStep(await runScan(loop, event.item)),
  ask_jev: async (loop, event) => decideChoice(await askJev(loop, event.focus)),
  // D: Jev's choice.
  chose_not_visible: async (loop, event) => orBeforeStep(await locateByVision(loop, event.decision)),
  chose_operate: async (loop, event) => orBeforeStep(await perform(loop, event.decision)),
  chose_no_action: async (loop, event) => orBeforeStep(await settleNoAction(loop, event.decision)),
  chose_done: async (loop, event) => orBeforeStep(await concludeDone(loop, event.decision)),
  chose_blocked: async (loop, event) => orBeforeStep(await concludeBlocked(loop, event.decision)),
  chose_escalate: (loop, event) => concludeEscalate(loop, event.decision),
  chose_needs_human: (loop, event) => concludeNeedsHuman(loop, event.decision),
  chose_nothing: (loop, event) => concludeNothing(loop, event.decision),
  restart: () => BEFORE_STEP,
};

/** Runs the box of one event. */
function dispatch<K extends LoopEvent["next"]>(loop: Loop, event: Extract<LoopEvent, { next: K }>, budget: Budget) {
  return handlers[event.next](loop, event as never, budget);
}

/** Runs events from the head of the loop until the attempt has a result. */
export async function runEvents(loop: Loop, budget: Budget): Promise<AgentResult> {
  let handled: Handled = BEFORE_STEP;
  while (!isResult(handled)) handled = await dispatch(loop, handled, budget);
  return handled;
}

function isResult(handled: Handled): handled is AgentResult {
  return "outcome" in handled;
}

/** The events of one step, up to the next head of the loop. A page that changed under it is noted, then the loop goes on. */
async function guardedStep(loop: Loop, budget: Budget): Promise<Handled> {
  const { run, options } = loop;
  run.decision = null;
  const executedBefore = run.history.length;
  try {
    if (!(await run.browser.fresh(run.page))) run.page = await run.browser.observe();
    throwIfAborted(options.signal);
    let handled: Handled = decideFocus(loop);
    while (!isResult(handled) && handled.next !== "before_step") handled = await dispatch(loop, handled, budget);
    return handled;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof StalePage) {
      await noteStale(run, error, executedBefore);
      return BEFORE_STEP;
    }
    const failed = run.failure(error);
    if (failed) return failed;
    throw error;
  } finally {
    run.flushCalls();
  }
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
