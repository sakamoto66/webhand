/**
 * A press that would finalize a number other than Claude's is not made. The numbers are read and compared here;
 * Jev is asked only whether the control finalizes, in the same request that chooses it.
 */

import { quote } from "../core/format.ts";
import type { Action, Decision, Page, Value } from "../core/types.ts";
import { actionSpace } from "../policies/base.ts";
import type { Attempt } from "./attempt.ts";
import { type AgentResult, ESCALATE } from "./outcomes.ts";

/** Refused presses per attempt before the difference is handed to Claude. */
const MAX_REFUSALS = 2;

/** A number with an optional short unit or currency sign, and nothing else: "3", "22 °C", "$1,200", "3個". */
const NUMBER = /^[¥$€£]?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:[%°℃℉]\s*[CF]?|[^\d\s.,:/-]{1,4})?$/;

export interface Mismatch {
  label: string;
  shown: string;
  wanted: string;
}

function numberIn(text: string): number | null {
  const found = NUMBER.exec(text.trim());
  return found ? Number(found[1].replaceAll(",", "")) : null;
}

const labelKey = (label: string): string =>
  label
    .replace(/[\s*:：]+$/u, "")
    .trim()
    .toLowerCase();

/** What the page shows under a label: fields of that name, and a line of text that is the label, with its value. */
function shownUnder(page: Page, key: string): string[] {
  const [elements] = actionSpace(page.actions ?? []);
  const fields = elements
    .filter((e) => e.operations.includes("TYPE_TEXT") || e.operations.includes("SELECT"))
    .filter((e) => labelKey(String(e.label)) === key)
    .map((e) => String(e.value ?? ""));
  if (fields.length) return fields;
  const lines = String(page.text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const texts: string[] = [];
  for (const [i, line] of lines.entries()) {
    const [head, ...rest] = line.split(/[:：]/u);
    if (labelKey(head) !== key) continue;
    texts.push(rest.join(":").trim() || (lines[i + 1] ?? ""));
  }
  return texts;
}

/** The first of Claude's numbers that the page shows differently. A label the page does not show is not judged. */
export function mismatch(page: Page, values: Value[]): Mismatch | null {
  const wanted = new Map<string, { label: string; numbers: Map<number, string> }>();
  for (const { label, value } of values) {
    const number = numberIn(value);
    if (number === null) continue;
    const key = labelKey(label);
    const entry = wanted.get(key) ?? { label, numbers: new Map<number, string>() };
    entry.numbers.set(number, value);
    wanted.set(key, entry);
  }
  for (const [key, { label, numbers }] of wanted) {
    const shown = shownUnder(page, key).filter((text) => numberIn(text) !== null);
    if (!shown.length || shown.some((text) => numbers.has(numberIn(text) as number))) continue;
    return { label, shown: shown[0], wanted: [...numbers.values()].join(" or ") };
  }
  return null;
}

/** The page as Jev is asked about it: with a number that differs, each click is also asked whether it finalizes. */
export function markForGuard(page: Page, values: Value[]): Page {
  return mismatch(page, values) ? { ...page, ask_finalizes: true } : page;
}

/** Whether the text is a plain number (see NUMBER): the only values the guard can compare. */
function numericShown(text: string): boolean {
  return numberIn(text) !== null;
}

/**
 * A numeric field on a page whose goal mentions a number, with no numeric plan value for its label, before Jev runs.
 * A stepper can reach its number by clicks alone, so the mid-loop missing-value check never fires for it and the
 * guard above would stay blind; asking the host for the value up front keeps the guard armed. Null when the goal
 * mentions no number, every numeric field already has a plan value, or no numeric field is showing.
 */
export function missingNumericValue(
  page: Page,
  plan: { goal?: string; items?: { what: string }[]; values?: Value[] },
): { detail: string; field: Record<string, unknown> } | null {
  if (!page) return null;
  const goalText = [plan.goal ?? "", ...(plan.items ?? []).map((item) => item.what)].join(" ");
  if (!/\d/.test(goalText)) return null;
  const wanted = new Set((plan.values ?? []).filter((v) => numberIn(v.value) !== null).map((v) => labelKey(v.label)));
  const [elements] = actionSpace(page.actions ?? []);
  for (const el of elements) {
    const operations: string[] = el.operations ?? [];
    if (!operations.includes("TYPE_TEXT")) continue;
    if (el.role !== "spinbutton" && !numericShown(String(el.value ?? ""))) continue;
    const label = String(el.label ?? "");
    if (wanted.has(labelKey(label))) continue;
    const field: Record<string, unknown> = { label, role: el.role ?? null, value: el.value ?? null };
    for (const key of ["placeholder", "pattern"]) {
      if (el[key]) field[key] = el[key];
    }
    const shown = String(el.value ?? "").trim() || "(empty)";
    return {
      detail:
        `${quote(label)} shows ${shown}, and the goal mentions a number, but the plan has no value for it. ` +
        `Re-call browser_do with values {${JSON.stringify(label)}: "<wanted>"} (or the shown value to accept it).`,
      field,
    };
  }
  return null;
}

/** A refusal by the deterministic guards below: why the press was not made, for the host or the log. */
export interface GuardRefusal {
  kind: "credential" | "value";
  detail: string;
}

/** A human-actor item, or a resumed human_done, is the only sign that submitting a password form is intended. */
function personStepAllows(plan: {
  items?: { actor?: string }[];
  /** Persisted old sessions can reach browser_act before browser_do migrates their plan. */
  steps?: { actor?: string }[];
  instructions?: string[];
}): boolean {
  return (
    (plan.items ?? []).some((item) => item.actor === "human") ||
    (plan.steps ?? []).some((step) => step.actor === "human") ||
    (plan.instructions ?? []).some((i) => i.includes("completed the manual step"))
  );
}

const SIGNIN_LABEL = /sign[\s-]?in|log[\s-]?in|login|サインイン|ログイン|登录|登錄/iu;

/**
 * A click that submits a form holding an empty password field is not made unless the plan hands sign-in to a
 * person. Marks come from snapshot collection (password_submit); values of password fields are never read.
 * The label gate keeps ordinary submits in forms that merely contain a password field (a booking form with a
 * password box, say) pressable: only controls that present themselves as signing in are refused.
 */
export function credentialRefusal(
  action: Action | null | undefined,
  plan: { items?: { actor?: string }[]; steps?: { actor?: string }[]; instructions?: string[] },
): GuardRefusal | null {
  if (!action || (action.kind !== "click" && action.kind !== "click_box") || !action.password_submit) return null;
  if (!SIGNIN_LABEL.test(String(action.label ?? ""))) return null;
  if (personStepAllows(plan)) return null;
  return {
    kind: "credential",
    detail:
      `${quote(String(action.label))} was not pressed: it submits a form with a password field, and the plan ` +
      `has no human-actor item for sign-in. A person must enter credentials (resume with human_done afterwards if they have).`,
  };
}

const ADJUSTS = /increase|decrease|increment|decrement|plus|minus|stepper|more|less|\+|−|－|▲|▼|↑|↓/iu;
const ADJUST_ONLY = new Set(["+", "-", "−", "＋", "－"]);

/**
 * The guards for a host-chosen press (`browser_act`), which never asks Jev whether the control finalizes:
 * a password-form submit (above), or any press other than adjusting the mismatched field itself while a
 * numeric plan value differs from what the page shows. Null means press it.
 */
export function hostActRefusal(
  page: Page,
  decision: Decision,
  plan: { items?: { actor?: string }[]; steps?: { actor?: string }[]; instructions?: string[]; values?: Value[] },
): GuardRefusal | null {
  const action = decision.action as Action | null;
  if (!action) return null;
  const credential = credentialRefusal(action, plan);
  if (credential) return credential;
  if (action.kind !== "click" && action.kind !== "click_box") return null;
  const found = mismatch(page, plan.values ?? []);
  if (!found) return null;
  const label = String(action.label ?? "");
  const key = labelKey(label);
  const fieldKey = labelKey(found.label);
  const adjusts = key === fieldKey || ADJUST_ONLY.has(label.trim()) || (key.includes(fieldKey) && ADJUSTS.test(label));
  if (adjusts) return null;
  return {
    kind: "value",
    detail:
      `${quote(label)} was not pressed: ${quote(found.label)} shows ${found.shown}, but the plan's value is ${found.wanted}. ` +
      `Change it on the page first, repeating a step if needed.`,
  };
}

export class ValueGuard {
  private refusals = 0;
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** null: press it. "refused": not pressed, Jev is told why. A result: the attempt is handed to Claude. */
  check(decision: Decision): AgentResult | "refused" | null {
    const run = this.run;
    const action = decision.action as Action;
    if (action.kind !== "click" || decision.finalizes === null) return null;
    const found = mismatch(run.page, run.plan.values ?? []);
    if (!found) return null;
    const control = String(action.label);
    const refused = decision.finalizes >= 0.5;
    run.recorder.event("value_guard", {
      attempt: run.number,
      label: found.label,
      target: control,
      score: decision.finalizes,
      refused,
    });
    if (!refused) return null;
    const detail = `${quote(found.label)} shows ${found.shown}, but the plan's value is ${found.wanted}`;
    if (this.refusals >= MAX_REFUSALS) return run.finish(ESCALATE, `${quote(control)} was not pressed: ${detail}`);
    this.refusals += 1;
    run.tacticalHints.push(
      `${quote(control)} was not pressed: ${detail}. Change it on the page first, repeating a step if needed.`,
    );
    run.history.push({
      step: run.history.length + 1,
      attempt: run.number,
      kind: "verify",
      operation: "VALUE_GUARD",
      action: `Not pressed ${quote(control)}: ${detail}`,
      text: null,
      url: run.page.url,
      page_changed: true,
    });
    run.onChange(run.page);
    return "refused";
  }
}
