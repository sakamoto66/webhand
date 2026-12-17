/**
 * Which item the step advances: P hands a person's or the host's item over, N counts the ready items, and PK asks
 * Jev when more than one could be advanced.
 */

import type { Item } from "../../core/types.ts";
import type { Checklist } from "../checklist.ts";
import { type AgentResult, ESCALATE, NEEDS_HUMAN } from "../outcomes.ts";
import { type Loop, throwIfAborted } from "./context.ts";
import { stopWithExemptions } from "./stops.ts";

export interface Focus {
  focus: string | null;
  ended: AgentResult | null;
  restart?: boolean;
}

/** P → RH / RH2: a ready item that the host agent or a person must do ends the attempt. */
function handToOthers({ run }: Loop, checklist: Checklist): AgentResult | null {
  const host = checklist.readyBy("host");
  if (host) {
    return run.finish(ESCALATE, `checklist item "${host.id}" is for the host agent: ${host.what}`, {
      checklist: checklist.report(),
      pending_items: [host.id],
    });
  }
  const human = checklist.readyBy("human");
  if (human) {
    return run.finish(NEEDS_HUMAN, `a person must do checklist item "${human.id}": ${human.what}`, {
      checklist: checklist.report(),
      pending_items: [human.id],
    });
  }
  const read = checklist.readyItems().find((item) => item.kind === "read");
  if (read) {
    return run.finish(ESCALATE, `checklist item "${read.id}" needs the host to read the page with browser_read`, {
      checklist: checklist.report(),
    });
  }
  return null;
}

/** PK: Jev names one item. "stale" when the page changed under the question. */
async function pickByJev({ run, options }: Loop, checklist: Checklist): Promise<string | null | "stale"> {
  if (!run.policy.pickItem) return checklist.firstOpen()?.id ?? null;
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

/** N: one ready item needs no question; otherwise Jev picks one before the operation is asked. */
async function chooseFocus(loop: Loop, checklist: Checklist, ready: Item[]): Promise<Focus> {
  if (ready.length === 1) {
    checklist.noteFocus(ready[0].id);
    return { focus: ready[0].id, ended: null };
  }
  const answer = await pickByJev(loop, checklist);
  if (answer === "stale") return { focus: null, ended: null, restart: true };
  let picked = answer;
  if (ready.length && picked && !ready.some((item) => item.id === picked)) picked = ready[0].id;
  if (ready.length && !picked) {
    const reason = "Jev found no ready checklist item it could advance from this page";
    return { focus: null, ended: await stopWithExemptions(loop, reason) };
  }
  if (!ready.length) picked = focusWaiting(loop, checklist, picked);
  if (picked && !checklist.openItems().some((item) => item.id === picked)) picked = checklist.firstOpen()?.id ?? null;
  if (!picked) {
    if (!checklist.openItems().length) return { focus: null, ended: null };
    return { focus: null, ended: await stopWithExemptions(loop, "no checklist item can be advanced from this page") };
  }
  checklist.noteFocus(picked);
  return { focus: picked, ended: null };
}

/** Marks the checklist against the page, then decides what to advance. */
export async function advanceChecklist(loop: Loop): Promise<Focus> {
  const { checklist } = loop;
  if (!checklist) return { focus: null, ended: null };
  checklist.evaluate(loop.run.page);
  if (checklist.allDone()) return { focus: null, ended: null };
  const handed = handToOthers(loop, checklist);
  if (handed) return { focus: null, ended: handed };
  return chooseFocus(loop, checklist, checklist.readyItems());
}
