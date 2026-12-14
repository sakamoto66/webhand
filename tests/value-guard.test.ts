/** The guard on a press that would finalize a number other than the plan's. No model or Chrome. */

import { join } from "node:path";
import { expect, test } from "vitest";
import { type Actor, runAgent } from "../src/agent/index.ts";
import { mismatch } from "../src/agent/value-guard.ts";
import { Recorder } from "../src/core/metrics.ts";
import { Decision, type ModelCall, type Page, type Plan } from "../src/core/types.ts";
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

/** Presses Place order every time; the guard's question is answered with `score`. */
async function run(score: number, shown = "1") {
  const acts: string[] = [];
  let asked = 0;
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
  const decisions = [1, 2, 3].map(() => new Decision("CLICK", ORDER));
  const policy = {
    name: "jev",
    calls: [] as ModelCall[],
    config: () => ({}),
    choose: async () => decisions.shift() ?? new Decision("DONE"),
    scoreNoul: async () => {
      asked += 1;
      return new Map([["finalizes", score]]);
    },
  };
  const plan: Plan = { goal: "g", steps: [], values: values("Quantity", "3") };
  const recorder = new Recorder(join(tmpPath(), "run.jsonl"));
  const result = await runAgent(browser, policy, plan, recorder);
  recorder.close();
  return { result, acts, asked };
}

test("a finalizing press with another number is not made, and the third one goes to the host", async () => {
  const { result, acts, asked } = await run(0.9);
  expect(asked).toBe(1);
  expect(acts).toEqual([]);
  expect(result.outcome).toBe("ESCALATE");
  expect(result.detail).toContain('"Quantity" shows 1');
});

test("a press that does not finalize is made", async () => {
  const { result, acts, asked } = await run(0.1);
  expect(asked).toBe(1);
  expect(acts).toHaveLength(3);
  expect(result.outcome).toBe("GOAL_REPORTED");
});

test("nothing is asked when the numbers agree", async () => {
  const { acts, asked } = await run(0.9, "3");
  expect(acts).toHaveLength(3);
  expect(asked).toBe(0);
});
