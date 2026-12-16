/** The checklist questions: which item to advance next, and whether one item's done_when holds. */

import { describeItem, unmetRequires } from "../../core/checklist.ts";
import type { ClaimVerdict, Plan } from "../../core/types.ts";
import { type Json, validateChoice } from "../jev-client.ts";
import {
  CLAIM_MET,
  CLAIM_NOT_MET,
  CLAIM_UNKNOWN,
  EXEMPTION_SUGGESTION_RULES,
  ITEM_VERDICT_RULES,
  PICK_ITEM_NONE,
  PICK_ITEM_RULES,
} from "../prompts.ts";
import { taskBrief } from "./brief.ts";

const NO_ITEM = "NONE";
const VERDICTS: ClaimVerdict[] = [CLAIM_MET, CLAIM_NOT_MET, CLAIM_UNKNOWN];
const EXEMPTION_CHOICES = ["EXEMPT", "REQUIRED", "UNKNOWN"] as const;

function doneIds(plan: Plan): Set<string> {
  return new Set([
    ...(plan.checklist?.done ?? []),
    ...(plan.items ?? []).filter((item) => plan.marks?.[item.id] === "done").map((item) => item.id),
  ]);
}

/** One choice among the open items, ready before waiting, or NONE. Nothing is executed. */
export function buildPickItem(plan: Plan): Record<string, unknown> {
  const done = doneIds(plan);
  const criteria = new Map<string, string>();
  const open = (plan.items ?? []).filter((item) => !done.has(item.id));
  const ready = open.filter((item) => plan.marks?.[item.id] === "ready");
  const ordered = ready.length ? ready : open;
  for (const item of ordered) {
    const unmet = unmetRequires(item, done);
    const mark = plan.marks?.[item.id] ?? "open";
    const waiting = unmet.length ? ` — waiting on: ${unmet.join(", ")}` : "";
    criteria.set(item.id, `[${mark}] ${describeItem(item)} — done when: ${item.done_when}${waiting}`);
  }
  criteria.set(NO_ITEM, PICK_ITEM_NONE);
  return {
    item: {
      type: "choice",
      criteria,
      instructions: { ...taskBrief(plan), rules: PICK_ITEM_RULES },
    },
  };
}

export function parsePickItem(answers: Json, plan: Plan): { id: string | null; confidence: number } {
  const done = doneIds(plan);
  const open = (plan.items ?? []).filter((item) => !done.has(item.id)).map((item) => item.id);
  const ready = open.filter((id) => plan.marks?.[id] === "ready");
  const parsed = validateChoice(answers.item ?? {}, [...(ready.length ? ready : open), NO_ITEM]);
  return { id: parsed.choice === NO_ITEM ? null : parsed.choice, confidence: parsed.confidence };
}

/** One MET / NOT_MET / UNKNOWN question per item worded as a sentence. */
export function buildItemVerdicts(plan: Plan, ids: string[]): Record<string, unknown> {
  const brief = taskBrief(plan);
  const questions: Record<string, unknown> = {};
  for (const id of ids) {
    const item = (plan.items ?? []).find((candidate) => candidate.id === id);
    if (!item) continue;
    questions[`done_${id}`] = {
      type: "choice",
      criteria: new Map([
        [CLAIM_MET, `Visibly satisfied on this page: ${item.what} (${item.done_when})`],
        [CLAIM_NOT_MET, `Not yet satisfied on this page: ${item.what} (${item.done_when})`],
        [CLAIM_UNKNOWN, "Cannot tell from the current page observation"],
      ]),
      instructions: {
        ...brief,
        item: describeItem(item),
        done_when: item.done_when,
        rules: ITEM_VERDICT_RULES,
      },
    };
  }
  return questions;
}

export function parseItemVerdicts(answers: Json, ids: string[]): Map<string, ClaimVerdict> {
  const verdicts = new Map<string, ClaimVerdict>();
  for (const id of ids) {
    const answer = answers[`done_${id}`];
    if (!answer) continue;
    const choice = validateChoice(answer, VERDICTS).choice as ClaimVerdict;
    verdicts.set(id, choice);
  }
  return verdicts;
}

/** Parallel suggestions for open items; none of these answers marks an item done or removes it. */
export function buildExemptionSuggestions(plan: Plan, ids: string[]): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  const brief = taskBrief(plan);
  for (const id of ids) {
    const item = plan.items?.find((candidate) => candidate.id === id);
    if (!item) continue;
    questions[`exempt_${id}`] = {
      type: "choice",
      criteria: new Map([
        ["EXEMPT", `The goal is already satisfied without requiring this item: ${describeItem(item)}`],
        ["REQUIRED", `This item still appears necessary for the goal: ${describeItem(item)}`],
        ["UNKNOWN", "The current observation does not show whether this item is necessary"],
      ]),
      instructions: {
        ...brief,
        item: describeItem(item),
        done_when: item.done_when,
        rules: EXEMPTION_SUGGESTION_RULES,
      },
    };
  }
  return questions;
}

export function parseExemptionSuggestions(
  answers: Json,
  ids: string[],
): { id: string; choice: (typeof EXEMPTION_CHOICES)[number]; confidence: number }[] {
  return ids.flatMap((id) => {
    const answer = answers[`exempt_${id}`];
    if (!answer) return [];
    const parsed = validateChoice(answer, EXEMPTION_CHOICES);
    return [{ id, choice: parsed.choice, confidence: parsed.confidence }];
  });
}
