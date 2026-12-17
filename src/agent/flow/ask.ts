/** The two ways a step advances its item: SCAN reads a whole list, J asks Jev for one operation. */

import type { Decision, Item } from "../../core/types.ts";
import { type AgentResult, ESCALATE, STUCK } from "../outcomes.ts";
import { markForGuard } from "../value-guard.ts";
import { type Loop, type RunOptions, throwIfAborted } from "./context.ts";

/** A read item is the host agent's to do. */
export function handReadItem({ run, checklist }: Loop, item: Item | undefined): AgentResult | null {
  if (item?.kind !== "read" || !checklist) return null;
  const reason = `checklist item "${item.id}" needs the host to read the page with browser_read`;
  return run.finish(ESCALATE, reason, {
    checklist: checklist.report(),
    pending_items: [item.id],
  });
}

/** SC: the scan to run for the focused item, or null when the step asks Jev for an operation. */
export function scanFor(
  item: Item | undefined,
  options: RunOptions,
): { item: Item; scan: NonNullable<RunOptions["runChecklistAction"]> } | null {
  if (!item || (item.kind !== "compare" && item.kind !== "collect") || !options.runChecklistAction) return null;
  return { item, scan: options.runChecklistAction };
}

/** SCAN: the item is done only when the scan reached the end of the list. */
export async function runScan(
  { run, checklist, options }: Loop,
  { item, scan }: NonNullable<ReturnType<typeof scanFor>>,
): Promise<AgentResult | null> {
  const scanned = await scan(item, run.page);
  run.page = scanned.page;
  throwIfAborted(options.signal);
  run.onChange(run.page);
  if (!scanned.completed) {
    const reason =
      scanned.detail ??
      `checklist scan for item "${item.id}" stopped at ${scanned.stopped ?? "limit"} before the end of the list; call browser_do again to resume it from where it stopped`;
    checklist?.setStop(reason);
    run.recorder.event("checklist_scan", {
      attempt: run.number,
      item: item.id,
      kind: item.kind,
      completed: false,
      stopped: scanned.stopped ?? null,
    });
    return run.finish(STUCK, reason);
  }
  checklist?.completeScan(item.id);
  run.recorder.event("checklist_scan", {
    attempt: run.number,
    item: item.id,
    kind: item.kind,
    completed: true,
  });
  return null;
}

/** J: one request for the operation, its target and value, and the `done_<id>` judgments. */
export async function askJev({ run, checklist, options }: Loop, focus: string | null): Promise<Decision> {
  const { recorder, history, number: attempt } = run;
  run.decisions += 1;
  options.onDecision?.(run.decisions);
  const known = options.memory?.hints(run.page.url) ?? [];
  const lessons = options.memory?.lessons(run.page.url) ?? [];
  if (known.length) recorder.event("known_offered", { attempt, count: known.length });
  const shown =
    known.length || lessons.length
      ? { ...run.page, ...(known.length ? { known } : {}), ...(lessons.length ? { lessons } : {}) }
      : run.page;
  const active = checklist
    ? {
        ...run.activePlan(),
        marks: checklist.marks(),
        focus,
        ask_done: checklist.askDone(focus),
      }
    : run.activePlan();
  const decision = await run.policy.choose(markForGuard(shown, run.plan.values ?? []), active, history);
  throwIfAborted(options.signal);
  run.decision = decision;
  run.flushCalls();
  return decision;
}
