/**
 * A press that would finalize a number other than Claude's is not made. The numbers are read and compared here;
 * Jev is asked only whether the control finalizes, and only when a number differs.
 */

import { quote } from "../core/format.ts";
import type { Action, Page, Value } from "../core/types.ts";
import { actionSpace } from "../policies/base.ts";
import { FINALIZES } from "../policies/prompts.ts";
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

export class ValueGuard {
  private refusals = 0;
  /** Jev's answer for each control asked about, by URL and label. */
  private readonly scores = new Map<string, number>();
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** How likely pressing the control finalizes. Asked once per control. */
  private async finalizes(control: string): Promise<number> {
    const run = this.run;
    const key = JSON.stringify([run.page.url, control]);
    let score = this.scores.get(key);
    if (score === undefined) {
      const answers = await run.policy.scoreNoul?.(
        { page: { url: run.page.url, title: run.page.title, text: run.page.text }, control },
        [{ key: "finalizes", ...FINALIZES }],
        "value_guard",
      );
      run.flushCalls();
      score = answers?.get("finalizes") ?? 0;
      this.scores.set(key, score);
    }
    return score;
  }

  /** null: press it. "refused": not pressed, Jev is told why. A result: the attempt is handed to Claude. */
  async check(action: Action): Promise<AgentResult | "refused" | null> {
    const run = this.run;
    const { plan, policy } = run;
    if (action.kind !== "click" || !policy.scoreNoul) return null;
    const found = mismatch(run.page, plan.values ?? []);
    if (!found) return null;
    const control = String(action.label);
    const score = await this.finalizes(control);
    const refused = score >= 0.5;
    run.recorder.event("value_guard", { attempt: run.number, label: found.label, target: control, score, refused });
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
