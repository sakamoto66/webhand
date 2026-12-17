/**
 * Which item the step advances: P hands a person's or the host's item over, N counts the ready items, and PK asks
 * Jev when more than one could be advanced.
 */

import type { Item } from "../../core/types.ts";
import type { Checklist } from "../checklist.ts";
import { type AgentResult, ESCALATE, NEEDS_HUMAN } from "../outcomes.ts";
import { type Loop, throwIfAborted } from "./context.ts";

/** What the step does about its item, as P, N and SC decide it. */
export type FocusAction =
  | { next: "hand_to_host"; item: Item }
  | { next: "hand_to_human"; item: Item }
  | { next: "read_ready"; item: Item }
  | { next: "pick_item" }
  | { next: "restart" }
  | { next: "stop"; reason: string }
  | { next: "read_focus"; item: Item }
  | { next: "scan"; item: Item }
  | { next: "ask_jev"; focus: string | null };

/** Jev's pick of an item. "stale" when the page changed under the question. */
export type Pick = string | null | "stale";

/** PK: Jev names one item. */
export async function pickByJev({ run, options }: Loop): Promise<Pick> {
  const checklist = run.checklist as Checklist;
  run.decisions += 1;
  options.onDecision?.(run.decisions);
  const asking = { ...run.activePlan(), marks: checklist.marks(), focus: null };
  const answer = await (run.policy.pickItem as NonNullable<typeof run.policy.pickItem>)(run.page, asking);
  throwIfAborted(options.signal);
  run.flushCalls();
  const fresh = await run.browser.fresh(run.page);
  run.recorder.event("pick_item", {
    attempt: run.number,
    item: answer.id,
    confidence: answer.confidence,
    kept: fresh,
  });
  if (fresh) return answer.id;
  // Discard the stale answer and restart from a fresh page and a fresh readiness calculation.
  run.page = await run.browser.observe();
  checklist.evaluate(run.page);
  run.onChange(run.page);
  return "stale";
}

/** With nothing ready, the turn goes to satisfying a prerequisite of the first waiting item. */
function focusWaiting({ run }: Loop, checklist: Checklist, picked: string | null): string | null {
  checklist.noteNoReadyPick();
  const waiting = checklist.waitingItems()[0] ?? checklist.firstOpen();
  if (!waiting) return picked;
  const unmet = checklist.unmetOf(waiting.id);
  run.tacticalHints.push(
    `Checklist item "${waiting.id}" is waiting on ${unmet.join(" and ")}. Do not perform the waiting item; use this turn only to find a safe, observed way to satisfy one of its listed prerequisites.`,
  );
  return waiting.id;
}

/** SC: a list item is scanned, a read item is the host agent's, and any other item is asked of Jev. */
function focusOn({ checklist, options }: Loop, focus: string): FocusAction {
  const item = checklist?.items.find((candidate) => candidate.id === focus);
  if (item?.kind === "read") return { next: "read_focus", item };
  if (item && (item.kind === "compare" || item.kind === "collect") && options.runChecklistAction) {
    return { next: "scan", item };
  }
  return { next: "ask_jev", focus };
}

/**
 * The item to advance once Jev (or the first open item, for a policy that cannot pick) has named one. Nothing that
 * can be advanced stops the attempt; an item that cannot be named falls back to the first open one.
 */
function focusAfterPick(loop: Loop, checklist: Checklist, named: string | null): FocusAction {
  const ready = checklist.readyItems();
  let picked = named;
  if (ready.length && picked && !ready.some((item) => item.id === picked)) picked = ready[0].id;
  if (ready.length && !picked) {
    return { next: "stop", reason: "Jev found no ready checklist item it could advance from this page" };
  }
  if (!ready.length) picked = focusWaiting(loop, checklist, picked);
  if (picked && !checklist.openItems().some((item) => item.id === picked)) picked = checklist.firstOpen()?.id ?? null;
  if (!picked) {
    if (!checklist.openItems().length) return { next: "ask_jev", focus: null };
    return { next: "stop", reason: "no checklist item can be advanced from this page" };
  }
  checklist.noteFocus(picked);
  return focusOn(loop, picked);
}

/**
 * P, N and SC. Called a second time with Jev's pick when N finds more than one ready item and `pick_item` came back.
 */
export function decideFocus(loop: Loop, picked?: Pick): FocusAction {
  const { run, checklist } = loop;
  if (!checklist) return { next: "ask_jev", focus: null };
  if (picked === "stale") return { next: "restart" };
  if (picked !== undefined) return focusAfterPick(loop, checklist, picked);
  checklist.evaluate(run.page);
  if (checklist.allDone()) return { next: "ask_jev", focus: null };
  const host = checklist.readyBy("host"); // P
  if (host) return { next: "hand_to_host", item: host };
  const human = checklist.readyBy("human");
  if (human) return { next: "hand_to_human", item: human };
  const read = checklist.readyItems().find((item) => item.kind === "read");
  if (read) return { next: "read_ready", item: read };
  const ready = checklist.readyItems(); // N
  if (ready.length === 1) {
    checklist.noteFocus(ready[0].id);
    return focusOn(loop, ready[0].id);
  }
  if (run.policy.pickItem) return { next: "pick_item" };
  return focusAfterPick(loop, checklist, checklist.firstOpen()?.id ?? null);
}

/** RH / RH2: a ready item that the host agent or a person must do ends the attempt. */
export function handOver({ run, checklist }: Loop, action: FocusAction): AgentResult | null {
  if (!checklist) return null;
  if (action.next === "hand_to_host") {
    const { item } = action;
    return run.finish(ESCALATE, `checklist item "${item.id}" is for the host agent: ${item.what}`, {
      checklist: checklist.report(),
      pending_items: [item.id],
    });
  }
  if (action.next === "hand_to_human") {
    const { item } = action;
    return run.finish(NEEDS_HUMAN, `a person must do checklist item "${item.id}": ${item.what}`, {
      checklist: checklist.report(),
      pending_items: [item.id],
    });
  }
  if (action.next === "read_ready") {
    return run.finish(
      ESCALATE,
      `checklist item "${action.item.id}" needs the host to read the page with browser_read`,
      { checklist: checklist.report() },
    );
  }
  return null;
}
