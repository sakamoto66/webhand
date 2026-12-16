/** What several tasks put in their questions. */

import { describeItem } from "../../core/checklist.ts";
import type { Plan } from "../../core/types.ts";
import type { Candidate } from "../../scans/compare.ts";
import { checklistText, jevGoal, planText } from "../base.ts";

/** Claude's plan travels with every question, not only in the state. */
export function taskBrief(plan: Plan): Record<string, unknown> {
  const brief: Record<string, unknown> = { goal: jevGoal(plan) };
  if (plan.steps?.length) brief.plan = planText(plan);
  if (plan.items?.length) brief.checklist = checklistText(plan);
  const focused = plan.items?.find((item) => item.id === plan.focus);
  if (focused) brief.now = `${describeItem(focused)} — done when: ${focused.done_when}`;
  if (plan.notes?.length) brief.notes_from_earlier_attempts = plan.notes;
  if (plan.instructions?.length) brief.host_agent_instructions = plan.instructions;
  return brief;
}

export function candidateCriterion(item: Candidate): string {
  const context = item.context && item.context !== item.action.label ? ` — ${item.context}` : "";
  return `[${item.key}] ${item.action.label}${context}`;
}
