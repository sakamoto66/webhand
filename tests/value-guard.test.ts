/** The guard on a press that would finalize a number other than the plan's. No model or Chrome. */

import { join } from "node:path";
import { expect, test } from "vitest";
import { type Actor, runAgent } from "../src/agent/index.ts";
import { mismatch } from "../src/agent/value-guard.ts";
import { Recorder } from "../src/core/metrics.ts";
import { Decision, type ModelCall, type Page, type Plan } from "../src/core/types.ts";
import { chooseQuestions, parseChoice } from "../src/policies/tasks/choose.ts";
import { tmpPath } from "./helpers.ts";

const ORDER = { id: "c", kind: "click", label: "Place order", node: 2 };
const FIELD = { id: "f", kind: "fill", label: "Quantity", node: 1, value: "1" };

const values = (label: string, value: string) => [{ label, value }];

test("a field of the value's label that shows another number is a mismatch", () => {
  const page: Page = { text: "", actions: [FIELD] };
  expect(mismatch(page, values("Quantity", "3"))).toEqual({ label: "Quantity", shown: "1", wanted: "3" });
  expect(mismatch(page, values("Quantity", "1"))).toBeNull();
  expect(mismatch(page, [...values("Quantity", "3"), ...values("Quantity", "1")])).toBeNull();
});

test("a number under its label in the page text is compared by its value", () => {
  const page: Page = { text: "Thermostat\nTarget temperature:\n21.0 °C\nSave", actions: [] };
  expect(mismatch(page, values("Target temperature", "22 °C"))?.shown).toBe("21.0 °C");
  expect(mismatch(page, values("Target temperature", "21"))).toBeNull();
  expect(mismatch({ text: "Total: $1,200", actions: [] }, values("Total", "1200"))).toBeNull();
});

test("text, dates, phone numbers, and labels the page does not show are not judged", () => {
  const page: Page = { text: "Phone: 03-1234-5678\nGuests\n2 stays found", actions: [FIELD] };
  expect(mismatch(page, values("Phone", "0312345678"))).toBeNull();
  expect(mismatch(page, values("Guests", "3"))).toBeNull();
  expect(mismatch(page, values("Quantity", "three"))).toBeNull();
  expect(mismatch(page, values("Copies", "3"))).toBeNull();
});

/** Presses Place order every time; Jev's answer to whether it finalizes is `score`. */
async function run(score: number, shown = "1") {
  const acts: string[] = [];
  const marked: boolean[] = [];
  const page = (): Page => ({
    url: "u",
    title: "t",
    text: "x",
    actions: [{ ...FIELD, value: shown }, ORDER],
    marker: acts.length,
  });
  const browser: Actor = {
    observe: async () => page(),
    fresh: async () => true,
    act: async (action: Page) => {
      acts.push(action.label);
    },
  };
  let left = 3;
  const policy = {
    name: "jev",
    calls: [] as ModelCall[],
    config: () => ({}),
    choose: async (seen: Page) => {
      marked.push(Boolean(seen.ask_finalizes));
      if (left-- <= 0) return new Decision("DONE");
      const decision = new Decision("CLICK", ORDER);
      if (seen.ask_finalizes) decision.finalizes = score;
      return decision;
    },
  };
  const plan: Plan = { goal: "g", steps: [], values: values("Quantity", "3") };
  const recorder = new Recorder(join(tmpPath(), "run.jsonl"));
  const result = await runAgent(browser, policy, plan, recorder);
  recorder.close();
  return { result, acts, marked };
}

test("a finalizing press with another number is not made, and the third one goes to the host", async () => {
  const { result, acts } = await run(0.9);
  expect(acts).toEqual([]);
  expect(result.outcome).toBe("ESCALATE");
  expect(result.detail).toContain('"Quantity" shows 1');
});

test("a press that does not finalize is made", async () => {
  const { result, acts } = await run(0.1);
  expect(acts).toHaveLength(3);
  expect(result.outcome).toBe("GOAL_REPORTED");
});

test("nothing is asked when the numbers agree", async () => {
  const { acts, marked } = await run(0.9, "3");
  expect(acts).toHaveLength(3);
  expect(marked).not.toContain(true);
});

test("the choose request asks about each click only on a marked page, and reads the chosen one's answer", () => {
  const targets = new Map([["CLICK", new Map([["2", ORDER]])]]);
  const plan: Plan = { goal: "g", steps: [], values: [] };
  expect(Object.keys(chooseQuestions(plan, targets, new Map(), new Map())[0])).not.toContain("finalizes_2");
  const [questions, operations] = chooseQuestions(plan, targets, new Map(), new Map(), { finalizes: true });
  expect(Object.keys(questions)).toContain("finalizes_2");
  const sure = (choice: string, keys: string[]) => ({
    choice,
    confidence: 1,
    probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? 1 : 0])),
  });
  const answers = {
    operation: sure("CLICK", Object.keys(operations)),
    click_target: sure("2", ["2", "NOT_VISIBLE"]),
    finalizes_2: { noul: 0.9, confidence: 1 },
  };
  const page: Page = { actions: [FIELD, ORDER] };
  expect(parseChoice(answers, { page, targets, operations }, new Map(), new Map()).finalizes).toBe(0.9);
});
